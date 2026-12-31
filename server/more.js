// Import tools with undo, Word templates, price lists and variants, card reservations, reversing entries and screen languages.
import { Binary } from 'mongodb'
import { toCsv } from '../shared/csv.js'
import { WORDS } from '../shared/lang.js'
import { LISTS, MENUS, MODELS, PRIVATE, canWrite, fieldOf, listLabel, modelNamed } from '../shared/schema.js'
import { inWords } from '../shared/words.js'
import { guardRecord } from './access.js'
import { ACTIONS, findRel, importRows } from './actions.js'
import { col, db } from './db.js'
import { Fail, addDays, chat, cleanFields, create, few, get, link, may, now, num, prepare, remove, round, setting, today, update } from './core.js'
import { fill, sample } from './docx.js'
import { keep, payNow } from './features.js'
import { FIXED, priceOf, taxToClose } from './reports.js'
import { resetLink } from './reset.js'

const set = (k, d, user, patch, note) => update(k, d._id, patch, user, { internal: true, note }), say = (message, more) => ({ message, ...more }), many = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`
const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9\u00c0-\uffff]/g, ''), file = (name, rows, message) => say(message || `${name} downloaded`, { download: { name, text: toCsv(rows) } })

// ---------- what new records start with, from Settings ----------
prepare.push(async (k, d) => {
  if (k === 'mapping' && d.template) { const t = await get('etlTemplate', d.template.id); if (t.model && t.model !== d.model) throw new Fail(`The model template ${t.name} is for ${LISTS.mapModel[t.model]}`); d.sheetName ||= t.sheetName }
  if (k === 'quote' && !d.expiryDate) { const n = num(await setting('quoteValidDays')); if (n > 0) d.expiryDate = addDays(today(), n) }
  if (['quote', 'proforma', 'bill'].includes(k) && !d.currency) { const c = await setting('companyCurrency'); if (c) d.currency = link(await col('currency').findOne({ $or: [{ code: c }, { name: c }] })) }
})

// A new account without a code gets the next free number of its type, by the sequence of the user's company or the one for all.
// ponytail: two accounts saved in the same instant could get one number; add a unique index if that ever matters
prepare.push(async (k, d, user) => {
  if (k !== 'account' || d.code || !d.accType) return
  const all = await col('accountSequence').find({ accType: d.accType }).toArray(), s = all.find(x => x.company && x.company.id === user?.company?.id) || all.find(x => !x.company); if (!s) return
  const used = new Set([...FIXED.keys(), ...await col('account').distinct('code')]), [, head, tail] = /^(.*?)(\d{1,9})$/.exec(s.code)
  let n = +tail; const code = () => head + String(n).padStart(tail.length, '0'); while (used.has(code())) n++; d.code = code()
})

// ---------- imports ----------
const typed = m => Object.values(m.fields).filter(f => !m.readonly.includes(f.key) && f.type !== 'password')
const rowsOf = (d, { head, body }) => body.map(r => Object.fromEntries((d.columns || []).filter(c => c.field).map(c => {
  const raw = r[head.indexOf(c.source)] || c.defaultValue, f = MODELS[d.model].fields[c.field], hit = raw && (d.values || []).find(v => norm(v.from) === norm(raw) && (!v.field || [c.field, f?.label, c.source].some(x => norm(x) === norm(v.field)))); return [c.field, hit ? hit.to : raw]
})))
// What an import does with records that exist: the model template decides, and the mapping's own Skip setting is used without one.
async function planOf(d, child) {
  const t = d.template && await col('etlTemplate').findOne({ _id: d.template.id }), m = MODELS[d.model], asked = t?.operation || 'Create New', op = asked === 'Create New' && (d.skipKnown || child) ? 'Skip Row' : asked
  const f = t?.recordKey ? Object.values(m.fields).find(x => [x.key, x.label].some(y => norm(y) === norm(t.recordKey))) : m.fields.name
  if (!f && child && !t?.recordKey && !d.skipKnown) return { op: 'Create New' }
  if (op !== 'Create New' && !f) throw new Fail(`${m.label} has no field "${t?.recordKey || 'Name'}". Check the Record Identifier Field of the model template.`)
  return { op, key: f?.key, path: f?.type === 'rel' ? f.key + '.name' : f?.key }
}
// Everything that would stop one row, field by field, without saving it.
async function problemsOf(m, row, n, known, exists) {
  const out = [], add = (field, value, problem) => out.push({ row: n, field, value: value ?? null, problem })
  for (const [key, v] of Object.entries(row)) {
    const f = m.fields[key] || (key === 'ref' && m.prefix ? { key, label: 'Reference', type: 'text' } : null); if (!f) { add(key, v, 'There is no such field'); continue } if (v === '' || v === undefined || v === null) continue
    try { if (f.type !== 'rel') cleanFields([f], { [key]: v }); else { const id = `${f.opt}/${v}`; if (!known.has(id)) known.set(id, await findRel(f, v).then(() => null, e => { if (!e.status) throw e; return e.message })); if (known.get(id)) throw new Fail(known.get(id)) } } catch (e) { if (!e.status) throw e; add(f.label, v, e.message) }
  }
  if (!row.ref && !exists) for (const key of m.required) if (!row[key]) add(m.fields[key].label, null, `${m.fields[key].label} is required`)
  return out
}
const scanned = d => { if (!d.data?.body) throw new Fail('Scan a file first'); return d.data }
// The mappings to run in order: children before their parent, each once.
async function family(d, child = false, seen = new Set()) {
  if (seen.has(d._id)) return []; seen.add(d._id); const out = []
  for (const c of d.children || []) if (c.mapping) out.push(...await family(await get('mapping', c.mapping.id), true, seen))
  return [...out, { d, child }]
}
async function rowsToRun({ d, child }, data) {
  const m = MODELS[d.model], seen = new Set(); let rows = rowsOf(d, data).map((r, i) => ({ r, n: i + 1 }))
  if (child) rows = rows.filter(({ r }) => { const id = JSON.stringify(r); return m.required.some(k => r[k]) && !seen.has(id) && seen.add(id) })
  const { op, key, path } = await planOf(d, child), known = new Map(), all = rows.length; if (op === 'Create New') return { rows, known, skipped: 0 }
  // Records by the value of the identifier field, as text; null when two records share it.
  const want = [...new Set(rows.map(x => x.r[key]).filter(Boolean))], have = new Map()
  for (const x of await col(d.model).find({ [path]: { $in: want.flatMap(v => [v, ...(Number.isFinite(+v) ? [+v] : [])]) } }, { projection: { [path]: 1 } }).toArray()) { const v = String(x[key]?.name ?? x[key]); have.set(v, have.has(v) ? null : x._id) }
  if (op === 'Skip Row') rows = rows.filter(({ r }) => !have.has(String(r[key])))
  else for (const { r } of rows) if (have.has(String(r[key]))) known.set(r, have.get(String(r[key])))
  return { rows, known, skipped: all - rows.length }
}
const mapping = {
  async runImport(d, _, user, op) { // op: an operation made by hand, which then holds the result
    const data = scanned(d), made = [], problems = [], errors = []; let created = 0, updated = 0, skipped = 0
    for (const x of await family(d)) {
      const { rows, known: fits, skipped: left } = await rowsToRun(x, data), k = x.d.model, r = await importRows(k, rows.map(y => y.r), user, doc => made.push({ k, id: doc._id }), fits), known = new Map(); created += r.created; updated += r.updated; skipped += left
      for (const e of r.errors) { const [, i, text] = /^Row (\d+): (.*)$/s.exec(e), { r: row, n } = rows[i - 1], why = await problemsOf(MODELS[k], row, n, known, fits.has(row)); problems.push(...(why.length ? why : [{ row: n, field: null, value: null, problem: text }]).map(p => ({ ...p, problem: x.child ? `${x.d.name}: ${p.problem}` : p.problem }))); errors.push(`Row ${n}: ${text}`) }
    }
    const result = { model: d.model, created, updated, skipped, failed: errors.length, errors: errors.join('\n'), problems, ranOn: now() }, run = op ? await set('etlRun', op, user, result, 'Executed') : await create('etlRun', { name: `${d.name} run`, mapping: link(d), ...result }, user, { internal: true })
    await col('etlRun').updateOne({ _id: run._id }, { $set: { data: made } }) // what Revoke Data deletes
    await set('mapping', d, user, { state: 'Imported', problems }, `${created} records imported, ${updated} updated`); return say([`${created} imported`, updated && `${updated} updated`, skipped && `${skipped} skipped`, `${errors.length} failed`].filter(Boolean).join(', '), { open: `m/etlRun/${run._id}` })
  },
  async checkData(d, _, user) {
    const data = scanned(d), known = new Map(), problems = []
    for (const x of await family(d)) { const { rows, known: fits } = await rowsToRun(x, data); for (const { r, n } of rows) if (problems.length < 2000) problems.push(...(await problemsOf(MODELS[x.d.model], r, n, known, fits.has(r))).map(p => ({ ...p, problem: x.child ? `${x.d.name}: ${p.problem}` : p.problem }))) }
    await set('mapping', d, user, { problems }, `${problems.length} discrepancies found`); return say(problems.length ? `${problems.length} discrepancies found. See the discrepancy log. Nothing was imported.` : 'No discrepancies. The file is ready to import.')
  },
  async createMasters(d, _, user) {
    const m = MODELS[d.model], want = new Map(), left = new Set(); let n = 0
    for (const r of rowsOf(d, scanned(d))) for (const [key, v] of Object.entries(r)) { const f = m.fields[key]; if (f?.type === 'rel' && v) want.set(`${f.opt}/${v}`, [f, v]) }
    for (const [f, v] of want.values()) {
      if (await findRel(f, v).then(() => true, e => { if (!e.status) throw e; return false })) continue; const t = MODELS[f.opt]
      if (PRIVATE.includes(f.opt) || t.prefix || t.required.some(x => x !== 'name') || !canWrite(user.role, f.opt, user.rights)) { left.add(f.label); continue }
      try { await create(f.opt, { name: v }, user); n++ } catch (e) { if (!e.status) throw e; left.add(f.label) }
    }
    if (!n && !left.size) throw new Fail('Nothing is missing: every linked name exists'); return say(`${many(n, 'record')} created${left.size ? `. Add these by hand: ${[...left].join(', ')}` : ''}`)
  },
  downloadMapping: async d => file(`${d.name} mapping.csv`, [['Source Sheet Column', 'Field', 'Field Name', 'Default Value'], ...(d.columns || []).map(c => [c.source, c.field, MODELS[d.model].fields[c.field]?.label, c.defaultValue])]),
  downloadTemplate: async d => file(`${d.name} template.csv`, [d.columns?.length ? d.columns.map(c => c.source) : typed(MODELS[d.model]).map(f => f.label)]),
}
const etlTemplate = {
  async fillFields(d, _, user) {
    if (!d.model) throw new Fail('Choose a Model first'); const m = MODELS[d.model], have = new Set((d.fields || []).flatMap(x => [norm(x.field), norm(x.source)])), add = typed(m).filter(f => !have.has(norm(f.key)) && !have.has(norm(f.label))).map(f => ({ source: f.label, field: f.key, needed: m.required.includes(f.key) }))
    if (!add.length) throw new Fail('Every field is in the list already'); await set('etlTemplate', d, user, { fields: [...(d.fields || []), ...add] }, `${add.length} fields added`); return say(`${many(add.length, 'field')} added`)
  },
  downloadTemplate: async d => { if (!d.fields?.length && !d.model) throw new Fail('Choose a Model first'); return file(`${d.name} template.csv`, [d.fields?.length ? d.fields.map(x => x.source) : typed(MODELS[d.model]).map(f => f.label)]) },
}
prepare.push((k, d) => { if (k !== 'etlRun') return; if (!d.mapping) throw new Fail('Choose a mapping'); d.name ||= `${d.mapping.name} run` })
const etlRun = { async executeRun(d, _, user) {
  if (!d.mapping) throw new Fail('Choose a mapping first'); const { n } = await col('etlRun').findOneAndUpdate({ _id: d._id, ranOn: null, busy: { $ne: true } }, { $set: { busy: true } }).then(x => ({ n: !!x })); if (!n) throw new Fail('This operation is already running', 409)
  try { return await mapping.runImport(await get('mapping', d.mapping.id), {}, user, d) } finally { await col('etlRun').updateOne({ _id: d._id }, { $unset: { busy: 1 } }) }
}, async revokeRun(d, _, user) {
  const left = [], kept = []; let n = 0; if (!Array.isArray(d.data)) throw new Fail('This import was made before Revoke Data existed: its records are not known')
  for (const x of [...d.data].reverse()) { // the last one first, because later records may use earlier ones
    const doc = await col(x.k).findOne({ _id: x.id }); if (!doc) continue
    try { if (doc.rev > 1) throw new Fail(`${doc.display} was changed after the import`); await remove(x.k, x.id, user); n++ } catch (e) { if (!e.status) throw e; left.unshift(x); kept.push(`${doc.display}: ${e.message}`) }
  }
  await set('etlRun', d, user, { kept: kept.join('\n') || null, ...(left.length ? {} : { revokedOn: now() }) }, `${n} imported records deleted`); await col('etlRun').updateOne({ _id: d._id }, { $set: { data: left } })
  return say(`${many(n, 'record')} deleted${left.length ? `, ${left.length} kept: ${kept[0]}` : ''}`)
} }

// ---------- Word templates ----------
const nf = new Intl.NumberFormat('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 }), df = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }), day = v => df.format(new Date(v.slice(0, 10) + 'T00:00Z'))
const text = (f, v) => { if (v === null || v === undefined || v === '') return ''; switch (f?.type) { case 'money': return nf.format(v); case 'date': return day(v); case 'dt': return `${day(v)} ${v.slice(11, 16)}`; case 'bool': return v ? 'Yes' : 'No'; case 'rel': return v.name; case 'rels': return v.map(x => x.name).join(', '); case 'tags': return v.join(', '); case 'sel': case 'radio': return listLabel(f.opt, v); case 'password': return ''; case 'image': return v.startsWith('data:') ? '' : v; default: return typeof v === 'object' ? '' : String(v) } }
const find = (m, name) => fieldOf(m, name) || Object.values(m.fields).find(f => norm(f.label) === norm(name)), read = (m, d, name) => { const f = find(m, name); return f ? text(f, f.key.split('.').reduce((o, k) => o?.[k], d)) : '' }
const reportModel = d => { const m = modelNamed(d.model); if (!m) throw new Fail('Choose the module this report prints'); return m }
const MONEY = [['revenue', 'Revenue charges'], ['cost', 'Cost charges']], CHARGE = ['description', 'partner', 'basis', 'units', 'rate', 'currency', 'amount']
const tablesOf = m => [...Object.values(m.lines), ...(m.fin ? MONEY.map(([key, label]) => ({ key, label, cols: CHARGE.map(c => MODELS.charge.fields[c]) })) : [])]
const templateOf = d => db.collection('files').find({ model: 'docReport', id: d._id, name: /\.docx$/i }).sort({ at: -1 }).limit(1).next()
// Only reports that have a Word file are offered on a record.
const ready = () => db.collection('files').distinct('id', { model: 'docReport', name: /\.docx$/i })
export const wordReports = async (k, doc) => (await col('docReport').find({ _id: { $in: await ready() }, active: true, model: { $in: [MODELS[k].one, MODELS[k].label, k] } }, { projection: { name: 1, wizard: 1, terms: 1, companies: 1 } }).toArray()).filter(r => !r.companies?.length || r.companies.some(c => c.id === doc.company?.id)).map(({ _id, name, wizard, terms }) => ({ id: _id, name, wizard: !!wizard, terms: terms || '' }))
// The value of a placeholder for one record: {{customer.name}}, or {{customer.name|your company}} with a text for when it is empty.
const orElse = fn => name => { const [key, ...alt] = name.split('|'); return fn(key.trim()) || alt.join('|').trim() }
async function valuesOf(m, doc, terms) {
  const near = new Map(await Promise.all(Object.values(m.fields).filter(x => x.type === 'rel' && !PRIVATE.includes(x.opt) && doc[x.key]).map(async x => [x.key, [MODELS[x.opt], await col(x.opt).findOne({ _id: doc[x.key].id })]])))
  if (!near.has('company')) near.set('company', [MODELS.company, await col('company').findOne({})])
  const extra = { today: day(today()), terms, display: doc.display, words: inWords(doc.total ?? doc.totals?.revenue ?? doc.amount, doc.currency?.name) }
  const known = name => { const [a, ...b] = name.split('|')[0].trim().split('.'), f = find(m, a), next = a === 'company' ? MODELS.company : f?.type === 'rel' && !PRIVATE.includes(f.opt) && MODELS[f.opt]; return Object.hasOwn(extra, name.split('|')[0].trim()) || !!(b.length ? next && find(next, b.join('.')) : f && f.type !== 'password') }
  return { known, value: orElse(name => { if (Object.hasOwn(extra, name)) return extra[name]; const [a, ...b] = name.split('.'), rel = b.length && (near.get(a) || near.get(find(m, a)?.key)); return rel ? (rel[1] ? read(rel[0], rel[1], b.join('.')) : '') : read(m, doc, name) }) }
}
export async function printWord(report, k, doc, terms) {
  const m = MODELS[k], f = await templateOf(report); if (!f) throw new Fail(`${report.name} has no Word file yet. Open Docx Reports and attach one, or use Create Sample Template.`)
  if (reportModel(report) !== m || !(await wordReports(k, doc)).some(r => r.id === report._id)) throw new Fail('This report is not available for this record')
  const charges = m.fin && !['house', 'master', 'job'].includes(k) || !m.fin ? [] : await col('charge').find({ [k + '.id']: doc._id }).toArray(), line = (cols, r) => orElse(c => { const x = cols.find(y => y.key === c || norm(y.label) === norm(c)); return x ? text(x, r[x.key]) : '' })
  const { value } = await valuesOf(m, doc, terms ?? report.terms ?? '')
  const rows = key => { const t = tablesOf(m).find(x => x.key === key); return t && (m.lines[key] ? doc[key] || [] : charges.filter(c => c.kind === key)).map(r => line(t.cols, r)) }
  return { name: `${report.name} ${doc.display}.docx`.replace(/[\\/\r\n"]/g, '_'), data: fill(Buffer.from(f.data.buffer), value, rows) }
}
const fieldRows = (m, tech) => [...['display', 'today', 'terms', 'words'].map(k => [{ display: 'Name of the record', today: 'Date of today', terms: 'Terms of this report', words: 'Amount in words' }[k], `{{${k}}}`, ...(tech ? [k, 'text', ''] : [])]), ...Object.values(m.fields).filter(f => f.type !== 'password').flatMap(f => [[f.label, `{{${f.key}}}`, ...(tech ? [f.key, f.type, ['rel', 'rels'].includes(f.type) ? f.opt : ''] : [])], ...(f.type === 'rel' && !PRIVATE.includes(f.opt) && MODELS[f.opt].fields.email ? [[`${f.label}: email`, `{{${f.key}.email}}`, ...(tech ? [`${f.key}.email`, 'email', ''] : [])]] : [])]), ...tablesOf(m).flatMap(t => t.cols.map(c => [`${t.label}: ${c.label} (one table row per line)`, `{{${t.key}.${c.key}}}`, ...(tech ? [`${t.key}.${c.key}`, c.type, c.type === 'rel' ? c.opt : ''] : [])]))]
const emailTemplate = { async previewTemplate(d, { record }, user) {
  const m = modelNamed(d.appliesTo); if (!m) throw new Fail('Fill in "Applies to" first, for example Quote')
  const id = Number(record?.id ?? record); if (!record || !Number.isInteger(id)) throw new Fail('Choose the record to show it for'); await guardRecord(user, m.key, id)
  const doc = await get(m.key, id), { value, known } = await valuesOf(m, doc, ''), tag = /\{\{\s*([^{}]+?)\s*\}\}/g, bad = new Set(), show = s => String(s || '').replace(tag, (all, name) => { if (!known(name)) { bad.add(all); return all } return value(name) })
  const lines = [['Subject', d.subject], ['From', d.from], ['To', d.to], ['Cc', d.cc], ['Reply To', d.replyTo], ['Report', d.reportName]].map(([label, s]) => [label, show(s)]).filter(x => x[1]), body = show(d.body)
  return say(bad.size ? `These placeholders do not exist: ${[...bad].join(', ')}` : 'Nothing was sent', { preview: { title: `${d.name} for ${doc.display}`, lines, body, bad: [...bad] } })
} }
const docReport = {
  async fieldsList(d) { const m = reportModel(d); return file(`${m.one} fields.csv`, [['Field', 'Write this in Word'], ...fieldRows(m)]) },
  async techFields(d) { const m = reportModel(d); return file(`${m.one} technical fields.csv`, [['Field', 'Write this in Word', 'Name', 'Type', 'Linked Record'], ...fieldRows(m, true)]) },
  async sampleTemplate(d, _, user) {
    const m = reportModel(d), fields = [...(m.prefix ? [{ key: 'ref', label: 'Reference' }] : []), ...m.head.filter(b => b.fields && !b.cond).flatMap(b => b.fields).filter(f => !f.cond && !['password', 'qr'].includes(f.type))].slice(0, 24), data = sample(m.one, fields, tablesOf(m).filter(t => !t.fixed && t.cols.length).slice(0, 4).map(t => ({ ...t, cols: t.cols.slice(0, 6) }))), name = `${d.name} template.docx`.replace(/[\\/\r\n"]/g, '_')
    await db.collection('files').insertOne({ model: 'docReport', id: d._id, name, size: data.length, user: user.name, at: new Date().toISOString(), data: new Binary(data) }); await set('docReport', d, user, { template: name, output: 'DOCX', active: true }, `${name} created`)
    return say('Sample template attached. Download it under Files, change it in Word and attach it again: the newest file is used.')
  },
}

// ---------- price lists and variants ----------
async function listOf(customer, company) {
  const org = customer && await col('org').findOne({ _id: customer.id }), l = org?.pricelist && await col('pricelist').findOne({ _id: org.pricelist.id }); return l && l.active !== false && (!l.company || !company || l.company.id === company.id) ? l : null
}
export const priceFor = async (customer, company) => { const l = await listOf(customer, company); return (item, qty) => priceOf(item, l?.rules, qty, today()) }
async function applyPrices(q, _, user) {
  if (!['Draft', 'Renegotiate'].includes(q.state)) throw new Fail('Prices can be changed only while the quote is a draft'); const l = await listOf(q.customer, q.company); if (!l) throw new Fail('This customer has no price list. Set one on the organization first.')
  const items = new Map((await col('chargeMaster').find({ _id: { $in: (q.charges || []).map(c => c.charge?.id).filter(Boolean) } }).toArray()).map(c => [c._id, c])), rate = num(q.exRate) || 1; let n = 0
  const charges = (q.charges || []).map(c => { const item = items.get(c.charge?.id), hit = item && priceOf(item, l.rules, c.units, today(), true); if (!Number.isFinite(hit)) return c; n++; return { ...c, sell: round(hit * rate) } })
  if (!n) throw new Fail(`No rule of ${l.name} fits the charges of this quote`); await set('quote', q, user, { charges }, `Prices of ${l.name} applied`); return say(`${many(n, 'price')} taken from ${l.name}`)
}
async function makeVariants(d, _, user) {
  let sets = [[]]; for (const a of d.attributes || []) if (a.attribute) { const all = (await get('productAttribute', a.attribute.id)).values || [], pick = a.values?.length ? a.values.map(v => all.find(x => norm(x.name) === norm(v)) || { name: v, extra: 0 }) : all; if (pick.length) sets = sets.flatMap(s => pick.map(v => [...s, v])); if (sets.length > 100) throw new Fail('That gives more than 100 variants. Choose fewer values.') }
  if (!sets[0].length) throw new Fail('Add an attribute with values first'); const have = new Set((await col('chargeMaster').find({ 'variantOf.id': d._id }).toArray()).map(v => v.variant)), add = sets.map(s => [s.map(v => v.name).join(', '), total(s)]).filter(s => !have.has(s[0])); if (!add.length) throw new Fail('Every variant exists already')
  const { _id, rev, display, createdAt, updatedAt, followers, attributes, packs, barcode, favorite, ...base } = d; let n = have.size
  for (const [variant, extra] of add) await create('chargeMaster', { ...base, name: `${d.name} (${variant})`, code: d.code ? `${d.code}-${++n}` : null, sell: round(num(d.sell) + extra), variantOf: link(d), variant }, user, { internal: true })
  return say(`${many(add.length, 'variant')} created`)
}
const total = s => s.reduce((a, v) => a + num(v.extra), 0)

// ---------- invoices and entries ----------
const paper = d => `print/proforma/${d._id}?doc=${encodeURIComponent(d.invoiced ? 'Tax Invoice' : 'Pro-Forma Invoice')}`
const proforma = {
  async sendPrint(d, _, user) { const r = await ACTIONS.proforma.sendInvoice(d, {}, user); return { ...r, open: paper(d) } },
  previewInvoice: async d => say('This is what the customer sees', { open: paper(d) }),
  async paymentLink(d, _, user) { await chat('proforma', d._id, user, 'log', 'Payment link generated'); return say('Payment link ready', { link: { path: `/?invoice=${d._id}`, title: `Invoice ${d.invoiceNo || d.ref}` } }) },
  async capturePayment(d, _, user) {
    const amount = Math.min(num(d.authorised), num(d.due)); if (amount <= 0) throw new Fail('Nothing is due any more. Use Void Payment.')
    await payNow('proforma')(d, { amount, method: 'Card', reference: d.authorisedRef }, user); await keep('proforma', d._id, { authorised: null, authorisedOn: null, authorisedRef: null }, user, `${amount} captured`); return say(`${amount} captured and booked (dummy card, no money was moved)`)
  },
  async voidPayment(d, _, user) { await set('proforma', d, user, { authorised: null, authorisedOn: null, authorisedRef: null }, `${d.authorised} released`); return say('The reserved amount was released') },
}
// Moves the tax of a period from the tax accounts to one account with what is due. The entry starts as a draft for the accountant to post.
export async function closeTaxes({ from, to, company }, user) {
  const day = /^\d{4}-\d\d-\d\d$/, cs = few(company), one = cs?.length === 1 ? cs[0] : null; if (!day.test(from) || !day.test(to) || to < from) throw new Fail('Choose a period first')
  if (!one && await col('company').countDocuments() > 1) throw new Fail('Choose one company at the top of the page first. Each company closes its own taxes.')
  for (const e of await col('journalEntry').find({ closesFrom: { $lte: to }, closesTo: { $gte: from }, state: { $ne: 'Cancelled' }, ...(one && { 'company.id': one }) }).toArray()) if (!await reversed(e)) throw new Fail(`${e.ref} already closes the taxes from ${e.closesFrom} to ${e.closesTo}. Cancel or reverse it first.`, 409)
  const rows = await taxToClose(from, to, one ? [one] : null); if (!rows.length) throw new Fail('There is no tax to close in this period')
  const due = await col('account').findOne({ code: '2110' }), accounts = new Map((await col('account').find({ code: { $in: rows.map(r => r[0]) } }).toArray()).map(a => [a.code, a])), lost = rows.find(r => !accounts.has(r[0])); if (!due || lost) throw new Fail(`Add the account ${due ? lost[0] : '2110 Tax Due'} to the chart of accounts first`)
  const line = (a, x) => ({ account: link(a), description: `Taxes ${from} to ${to}`, debit: x < 0 ? -x : 0, credit: x > 0 ? x : 0 }), net = round(rows.reduce((s, r) => s + r[1], 0)) // x is the balance to take away
  const e = await create('journalEntry', { name: `Tax closing ${from} to ${to}`, date: to, company: one ? { id: one } : null, journal: link(await col('journal').findOne({ type: 'Miscellaneous' })), closesFrom: from, closesTo: to, lines: [...rows.map(([code, x]) => line(accounts.get(code), x)), ...(net ? [line(due, -net)] : [])] }, user, { internal: true })
  return say(`${e.ref} created as a draft. Check it, then post it.`, { open: `m/journalEntry/${e._id}` })
}
const reversed = d => col('journalEntry').findOne({ 'reversalOf.id': d._id, state: { $ne: 'Cancelled' } })
const journalEntry = {
  async reverseEntry(d, { date, reason }, user) {
    const on = date || today(); if (on < d.date) throw new Fail('The reverse date cannot be before the entry date'); if (d.reverseOn) throw new Fail(`This entry reverses itself on ${d.reverseOn}`); const old = await reversed(d); if (old) throw new Fail(`Already reversed by ${old.ref}`)
    const n = await create('journalEntry', { name: `Reversal of ${d.ref}${reason ? `: ${reason}` : ''}`, date: on, company: d.company, journal: d.journal, reference: d.reference, reversalOf: link(d), state: 'Posted', lines: d.lines.map(l => ({ ...l, debit: l.credit, credit: l.debit })) }, user, { internal: true }); return say(`Reversed by ${n.ref}`, { open: `m/journalEntry/${n._id}` })
  },
  async resetEntry(d, _, user) { const old = await reversed(d); if (old) throw new Fail(`Cancel ${old.ref}, which reverses this entry, first`); await set('journalEntry', d, user, { state: 'Draft', autoPost: false }, 'Reset to draft'); return say('The entry can be changed again') },
}
async function directAccept(q, { reason }, user) {
  if (!may(user, 'Accept quotes directly')) throw new Fail('You need the extra right "Accept quotes directly"', 403); if (!q.customer || !q.charges?.length) throw new Fail('Set the customer and add at least one charge first')
  if (q.approver && q.state !== 'Approved') throw new Fail(`${q.approver.name} must approve this quote first`); await chat('quote', q._id, user, 'log', `Accepted without sending it to the customer${reason ? `: ${reason}` : ''}`); return ACTIONS.quote.accept(q, {}, user)
}
const costSheet = k => async (d, { to, note }, user) => {
  const f = d.fin || {}; if (!f.estRev && !f.estCost) throw new Fail('This job has no charges yet'); const who = to || d.responsible?.name || d.salesAgent?.name || user.name
  await chat(k, d._id, user, 'log', `Job cost sheet sent to ${who} (email simulated). Revenue ${round(num(f.estRev))}, cost ${round(num(f.estCost))}, margin ${round(num(f.estRev) - num(f.estCost))}${note ? `. ${note}` : ''}`); return say(`Job cost sheet sent to ${who} (email simulated)`)
}

// ---------- languages ----------
// Puts the built-in translation and every page and button without one on the language record, where they can be corrected.
async function activateLanguage(d, _, user) {
  const known = WORDS[(d.isoCode || d.code || '').slice(0, 2).toLowerCase()] || {}, have = new Map((d.words || []).filter(w => w.en).map(w => [w.en, w.text])), all = new Set([...Object.keys(known), ...MENUS.flatMap(s => [s.label, ...s.groups.flatMap(g => [g[0], ...g[1].map(i => i[0].replace(/^#/, ''))])]), ...Object.values(MODELS).flatMap(m => m.actions.map(a => a.label))])
  const words = [...all].filter(Boolean).map(en => ({ en, text: have.get(en) || known[en] || null })).concat([...have].filter(([en]) => !all.has(en)).map(([en, t]) => ({ en, text: t }))).sort((a, b) => !a.text - !b.text), n = words.filter(w => w.text).length
  await set('language', d, user, { active: true, words }, 'Activated'); return say(/^en/i.test(d.isoCode || d.code) ? `${d.name} is active` : `${d.name} is active: ${n} of ${words.length} texts are translated. The others stay English until you fill them in.`)
}
export async function languageOf(user) {
  const l = user.language && await col('language').findOne({ _id: user.language.id, active: true }); return l ? { id: l._id, code: l.isoCode || l.code, rtl: l.direction === 'Right-to-Left', words: Object.fromEntries((l.words || []).filter(w => w.en && w.text).map(w => [w.en, w.text])) } : null
}

// The link opens the vendor portal, so say so when this vendor cannot get in yet.
const vendorLink = async (d, path, title, text) => { const v = d.vendor && await get('org', d.vendor.id); return say('Link ready', { link: { path, title, text: `${text}${v?.vendorPortal ? '' : ` ${v?.name || 'This vendor'} has no vendor portal access yet: turn it on in the organization first.`}` } }) }

export const NEWER = {
  emailTemplate,
  user: { resetLink },
  vendorBillRequest: { uploadLink: d => vendorLink(d, `/?request=${d._id}`, `Upload link for ${d.ref}`, 'The vendor signs in to the portal and lands on the form to send the bill for this request.') },
  bill: { shareBill: d => vendorLink(d, '/', `Bill ${d.ref}`, 'The vendor signs in to the portal and finds this bill, with what is paid and still open, under Your bills with us.') },
  mapping, etlTemplate, etlRun, docReport, proforma, journalEntry, chargeMaster: { makeVariants }, quote: { applyPrices, directAccept }, language: { activateLanguage },
  ...Object.fromEntries(['house', 'master', 'job'].map(k => [k, { sendCostSheet: costSheet(k) }])),
}
