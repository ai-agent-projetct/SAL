import { containerProblem, tidyContainer } from '../shared/container.js'
import { inWords } from '../shared/words.js'
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { col, db, nextId } from './db.js'
import { BOOKED, DIVISOR, LINK, LOCKED, MASTER_LIST, MEASURE, PORTAL_ROLES, SETTINGS, UNITS, applyLists, defaultsFor, MODELS, SYSTEM, fieldOf, listEntries, visible } from '../shared/schema.js'

export class Fail extends Error { constructor(msg, status = 400) { super(msg); this.status = status } }
const local = () => new Date().toLocaleString('sv').replace(' ', 'T') // server's own time zone, as people type dates
export const today = () => local().slice(0, 10)
export const now = () => local().slice(0, 16)
export const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10)
export const round = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100
export const num = v => (Number.isFinite(+v) ? +v : 0)
const KG = { kg: 1, lb: 0.45359237, t: 1000 }, M3 = { 'm³': 1, 'ft³': 0.028316847, l: 0.001 }
export const kg = x => num(x.weight) * (UNITS[x.weightUnit] ?? KG[x.weightUnit] ?? 1), m3 = x => num(x.volume) * (UNITS[x.volumeUnit] ?? M3[x.volumeUnit] ?? 1)
const total = (a, f) => round((a || []).reduce((s, x) => s + num(f(x)), 0))
export const model = k => (Object.hasOwn(MODELS, k) ? MODELS[k] : (() => { throw new Fail('Unknown record type', 404) })())
// One company or several, as a number, a list or '1,3'. Nothing chosen means all of them: null.
export const few = v => { const l = String(v ?? '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0); return l.length ? l : null }
export const link = d => (d ? { id: d._id, name: d.display } : null)
// Extra rights are ticked on the user record; administrators have them all.
export const may = (user, right) => user?.role === 'Administrator' || !!user?.rights?.includes(right)
// Other parts of the server add functions here; they run after every change with (kind, record, record before).
export const hooks = []
// These run on a new record just before it is saved: (kind, record).
export const prepare = []
export const setting = async code => (await col('setting').findOne({ code }))?.value ?? null
export const unitsFor = (d, basis) => ({ 'Chargeable Weight': d.chargeable, 'Gross Weight': d.grossWeight, Volume: d.volume, Container: (d.containers || []).reduce((s, c) => s + num(c.count ?? 1), 0), TEU: (d.containers || []).reduce((s, c) => s + num(c.count ?? 1) * num(c.teu), 0), Package: d.packs }[MEASURE[basis] ?? basis] || 1)

// ---------- depreciation and deferrals ----------
const monthEnd = d => new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7), 0)).toISOString().slice(0, 10)
export function addMonths(d, n) { const t = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1 + n, 1)).toISOString().slice(0, 10), end = monthEnd(t); return d === monthEnd(d) ? end : [t.slice(0, 8) + d.slice(8), end].sort()[0] } // the last day of a month stays the last day
// The lines that spread an amount. Prorata makes the first line smaller and adds one at the end; the last line always takes what is left.
export function spread({ value, salvage, method, factor, count, interval, first, prorata, prorataDate }) {
  const total = round(num(value) - num(salvage)), step = num(interval) || 1, before = addMonths(first, -step), span = Date.parse(first) - Date.parse(before)
  const part = prorata && prorataDate > before ? Math.max(0, Math.min(1, (Date.parse(first) - Date.parse(prorataDate)) / span)) : 1, n = Math.max(1, Math.round(num(count))) + (part < 1 ? 1 : 0), out = []; let left = total
  for (let i = 0; i < n; i++) { const amount = i === n - 1 ? left : Math.min(left, round((method === 'Declining' ? left * num(factor) : total / Math.round(num(count))) * (i ? 1 : part))); left = round(left - amount); if (amount > 0) out.push({ date: addMonths(first, i * step), amount, cumulative: round(total - left), left }) }
  return out
}
const KIND = { Asset: ['assetModel', '1500', '1510', '6300', '1000', 5, '12'], 'Deferred Expense': ['expenseModel', '1600', '1600', '6000', '5000', 12, '1'], 'Deferred Revenue': ['revenueModel', '2200', '2200', '4000', '4000', 12, '1'] }
async function computeAsset(d, old) {
  const [rel, ...rest] = KIND[d.kind], [own, against, expense, source, count, interval] = rest, t = d[rel] ? await col(MODELS.asset.fields[rel].opt).findOne({ _id: d[rel].id }) : null
  if (d.state === 'Draft') {
    if (!(num(d.value) > 0) || num(d.salvage) < 0 || num(d.salvage) > d.value) throw new Fail('The original value must be above zero and not below the part that is not depreciable')
    for (const f of ['method', 'factor', 'count', 'interval', 'journal', 'assetAccount', 'depreciationAccount', 'expenseAccount', 'sourceAccount']) d[f] ??= t?.[f] ?? null
    if (t?.prorata && old?.[rel]?.id !== t._id) d.prorata = true
    d.method ??= 'Straight Line'; d.count ??= count; d.interval ??= interval; d.acquired ??= today(); d.first ??= d.interval === '12' ? `${d.acquired.slice(0, 4)}-12-31` : monthEnd(d.acquired); d.prorataDate ??= d.acquired
    for (const [f, code] of [['assetAccount', own], ['depreciationAccount', against], ['expenseAccount', expense], ['sourceAccount', d.bill ? '5000' : source]]) d[f] ??= link(await col('account').findOne({ code }))
    if (!Number.isInteger(d.count) || d.count < 1 || d.count > 600) throw new Fail('The number of recognitions must be between 1 and 600')
    if (d.method === 'Declining' && !(d.factor > 0 && d.factor < 1)) throw new Fail('The declining factor must be between 0 and 1, for example 0.4')
    if (d.first < d.acquired) throw new Fail('The first recognition cannot be before the acquisition date')
    d.schedule = spread(d)
  }
  const on = ['Running', 'Closed'].includes(d.state); d.schedule = (d.schedule || []).map(l => ({ ...l, posted: on && l.date <= today() }))
  const done = d.schedule.filter(l => l.posted); d.posted = done.length; d.residual = round(d.value - num(d.salvage) - total(done, l => l.amount)); d.bookValue = round(d.value - total(done, l => l.amount))
  if (on) d.state = done.length === d.schedule.length ? 'Closed' : 'Running'
}

// ---------- closed periods ----------
// What a record puts in the accounts up to a day. Payments made through a payment record are counted there, not on the invoice.
function booked(k, d, to) {
  if (!d) return []
  const on = (date, ...x) => (date && date <= to ? [[date, ...x]] : []), id = x => x?.id ?? null
  if (k === 'proforma' || k === 'bill') return d.booked ? [...on(d.date, d.total, d.taxTotal, num(d.tdsTotal), id(d.customer || d.vendor), id(d.company), (d.lines || []).map(l => [l.subtotal, id(l.charge), id(l.analytic)])), ...(d.payments || []).filter(p => !p.meta).flatMap(p => on(p.date, p.amount))] : []
  if (k === 'payment') return d.state === 'Posted' ? on(d.date, d.amount, d.direction, id(d.partner), id(d.account), id(d.journal), id(d.toJournal), id(d.company)) : []
  if (k === 'journalEntry') { const ls = (d.lines || []).map(l => [id(l.account), num(l.debit), num(l.credit)]); return d.state === 'Posted' ? [...on(d.date, ls), ...on(d.reverseOn, ls)] : [] }
  if (k === 'interBranch') return ['Confirmed', 'Settled'].includes(d.state) ? [...on(d.date, d.amount, id(d.from), id(d.to)), ...on(d.settledOn, d.amount)] : []
  if (k === 'asset') return ['Running', 'Closed'].includes(d.state) ? [...on(d.acquired, d.value, id(d.assetAccount), id(d.sourceAccount)), ...(d.schedule || []).flatMap(l => on(l.date, l.amount, id(d.expenseAccount), id(d.depreciationAccount)))] : []
  return []
}
export async function guardLock(k, d, old) {
  if (!['proforma', 'bill', 'payment', 'journalEntry', 'interBranch', 'asset'].includes(k)) return
  const cos = [d, old].flatMap(x => [x?.company?.id, x?.from?.id, x?.to?.id]).filter(x => typeof x === 'number')
  for (const l of await col('lockDate').find({ active: true, date: { $ne: null } }).sort({ date: -1 }).toArray()) if ((!l.company || cos.includes(l.company.id)) && JSON.stringify(booked(k, d, l.date)) !== JSON.stringify(booked(k, old, l.date))) throw new Fail(`The books are closed up to ${l.date}. Use a later date, or change the lock date under Accounting.`, 409)
}

// ---------- taxes ----------
// Tax on one line and the net amount: a price can already include the tax. A reverse charge is reported by the buyer, so it adds nothing here.
export function taxOf(tax, amount, qty, all = new Map()) {
  let base = amount, net = amount, sum = 0
  for (const t of tax?.method === 'Group' ? (tax.children || []).map(c => all.get(c.id)).filter(Boolean) : tax ? [tax] : []) {
    if (t.reverse) continue
    const b = t.ownBase ? amount : base, x = round(t.method === 'Fixed' ? num(t.rate) * qty : t.included ? b - b / (1 + num(t.rate) / 100) : b * num(t.rate) / 100)
    sum += x; if (t.included) net -= x; if (t.affectBase) base += x
  }
  return { net: round(net), tax: round(sum) }
}

export const hash = (pw, salt = randomBytes(16).toString('hex')) => salt + ':' + scryptSync(String(pw), salt, 32).toString('hex')
export const verify = (pw, stored) => {
  if (!stored) return false
  const [salt, h] = stored.split(':')
  return timingSafeEqual(Buffer.from(h, 'hex'), scryptSync(String(pw), salt, 32))
}

// ---------- validation: only schema fields get in, coerced to their type ----------
function coerce(f, v) {
  if (v === undefined || v === null || v === '') return f.type === 'bool' ? false : null
  switch (f.type) {
    case 'num': case 'money': { const n = Number(v); if (!Number.isFinite(n)) throw new Fail(`${f.label} must be a number`); return n }
    case 'bool': return v === true || v === 'true' || v === 'Yes' || v === '1'
    case 'date': if (!/^\d{4}-\d\d-\d\d/.test(v) || Number.isNaN(Date.parse(String(v).slice(0, 10)))) throw new Fail(`${f.label} is not a valid date`); return String(v).slice(0, 10)
    case 'dt': if (Number.isNaN(Date.parse(v))) throw new Fail(`${f.label} is not a valid date and time`); return /^\d{4}-\d\d-\d\d$/.test(v) ? `${v}T00:00` : String(v).slice(0, 16).replace(' ', 'T')
    case 'rel': { const id = Number(v.id ?? v); if (!Number.isInteger(id)) throw new Fail(`${f.label}: choose a record from the list`); return { id, name: String(v.name ?? '') } }
    case 'rels': return (Array.isArray(v) ? v : []).map(x => coerce({ ...f, type: 'rel' }, x))
    case 'tags': return (Array.isArray(v) ? v : String(v).split(',')).map(x => String(x).trim()).filter(Boolean)
    case 'sel': case 'radio': if (!listEntries(f.opt).some(([k]) => k === v)) throw new Fail(`${f.label}: "${v}" is not an option`); return v
    case 'email': if (!/^\S+@\S+\.\S+$/.test(v)) throw new Fail(`${f.label} is not a valid email address`); return String(v).trim()
    // ponytail: pictures live in the record, made small by the browser; move them to files if records become heavy
    case 'image': if (!(/^https?:\/\/\S+$/.test(v) && v.length <= 2000) && !(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(v) && v.length <= 4e5)) throw new Fail(`${f.label}: choose a PNG, JPG or WebP picture, or enter an address that starts with https://`); return v
    default: return String(v).slice(0, 20000)
  }
}
export const cleanFields = (fields, body) => Object.fromEntries(fields.filter(f => f.key in (body || {})).map(f => [f.key, coerce(f, body[f.key])]))
export function clean(m, body, internal = false) {
  const out = cleanFields(Object.values(m.fields).filter(f => internal || !m.readonly.includes(f.key)), body)
  for (const [k, l] of Object.entries(m.lines)) if (Array.isArray(body?.[k]) && (internal || !l.fixed || k === 'vendorRates')) out[k] = body[k].slice(0, 2000).map(r => ({ ...cleanFields(l.cols, r), ...(internal && r.meta ? { meta: r.meta } : {}) }))
  return out
}
async function resolveRels(m, doc) { // take names from the database, never from the client
  const jobs = []
  const visit = (fields, o) => fields.forEach(f => { if (f.type === 'rel' && o[f.key]) jobs.push([f, o]); if (f.type === 'rels') (o[f.key] || []).forEach((_, i, list) => jobs.push([{ ...f, key: i }, list])) })
  visit(Object.values(m.fields), doc)
  for (const [k, l] of Object.entries(m.lines)) (doc[k] || []).forEach(r => visit(l.cols, r))
  const want = {}
  for (const [f, o] of jobs) (want[f.opt] ??= new Set()).add(o[f.key].id)
  const found = Object.fromEntries(await Promise.all(Object.entries(want).map(async ([k, ids]) => [k, new Map((await col(k).find({ _id: { $in: [...ids] } }, { projection: { display: 1 } }).toArray()).map(d => [d._id, d]))])))
  for (const [f, o] of jobs) { const d = found[f.opt].get(o[f.key].id); if (!d) throw new Fail(`${f.label}: that record no longer exists`); o[f.key] = link(d) }
}

// ---------- derived values ----------
const dayIn = (date, months, day) => { const [y, m] = date.split('-').map(Number), end = new Date(Date.UTC(y, m + months, 0)).getUTCDate(); return new Date(Date.UTC(y, m - 1 + months, Math.min(Math.max(1, day), end))).toISOString().slice(0, 10) }
const termDay = (l, date) => {
  const n = num(l.days); if (l.options === 'of the following month') return dayIn(date, 1, n); if (l.options === 'of the current month') return dayIn(date, 0, n)
  const due = addDays(l.options === 'days after the end of the invoice month' ? dayIn(date, 0, 31) : date, n), fixed = num(l.dayOfTheMonth)
  return fixed ? (dayIn(due, 0, fixed) < due ? dayIn(due, 1, fixed) : dayIn(due, 0, fixed)) : due
}
// The day on which the whole amount is due: the latest of the lines of the payment term.
export const dueOn = (term, date) => (term?.terms || []).map(l => termDay(l, date)).sort().at(-1) ?? null
// Shares money out over the parts of a payment schedule, the earliest part first.
export const payParts = (parts, paid) => parts.map(p => { const x = round(Math.min(Math.max(0, paid), p.amount)); paid = round(paid - x); return { ...p, paid: x, due: round(p.amount - x) } })
// The parts of a document with a payment term of two or more lines. The last part follows the due date of the document, which people may change.
function partsOf(term, d) {
  const owed = round(d.total - num(d.tdsTotal)); if (!(term?.terms?.length > 1) || !(owed > 0) || !d.dueDate) return []
  let left = owed; const parts = term.terms.map(l => { const amount = l.dueType === 'Balance' ? left : Math.min(left, round(l.dueType === 'Percent' ? owed * num(l.value) / 100 : num(l.value))); left = round(left - amount); return { dueDate: termDay(l, d.date), amount } }).filter(p => p.amount > 0).sort((a, b) => a.dueDate.localeCompare(b.dueDate))
  return payParts(parts.map((p, i) => ({ ...p, dueDate: i === parts.length - 1 || p.dueDate > d.dueDate ? d.dueDate : p.dueDate })), num(d.paid))
}
async function roundingOf(rule, exact) {
  const r = rule && await col('cashRounding').findOne({ _id: rule.id }), p = num(r?.precision); if (!(p > 0)) return 0
  const n = exact / p; return round((r.way === 'Up' ? Math.ceil(n - 1e-9) : r.way === 'Down' ? Math.floor(n + 1e-9) : Math.round(n + 1e-9)) * p - exact)
}
async function compute(k, d, old) {
  if (k === 'cashRounding' && !(num(d.precision) > 0)) throw new Fail('The rounding precision must be above zero, for example 0.05')
  if (k === 'serialNumber') d.preview = `${(d.prefix || '').replace('{y}', today().slice(0, 4)).replace('{m}', today().slice(5, 7))}${String(num(d.next) || 1).padStart(num(d.size), '0')}`
  if (k === 'accountSequence' && !/\d$/.test(d.code || '')) throw new Fail('The code is the first number to use, for example 6000')
  if (k === 'currency') { for (const r of d.rates || []) r.perUnit = num(r.rate) ? +(1 / r.rate).toFixed(6) : null; d.updated = (d.rates || []).map(r => r.date).filter(Boolean).sort().at(-1) ?? d.updated ?? null; if (!d.fullName) try { d.fullName = new Intl.DisplayNames('en', { type: 'currency' }).of(d.code || d.name) } catch { /* not a currency code */ } }
  if (k === 'sailing' || k === 'air') {
    const c = d.carrier && await col('carrier').findOne({ _id: d.carrier.id }), place = async p => { const port = p && await col('port').findOne({ _id: p.id }), land = port?.country && await col('country').findOne({ _id: port.country.id }); return land?.code || port?.code || '' }
    if (k === 'sailing') { d.scac ||= c?.scac ?? null; d.imo ||= (d.vessel && (await col('vessel').findOne({ _id: d.vessel.id }))?.imo) ?? null; d.transitDays ||= d.etd && d.eta ? Math.max(0, Math.round((Date.parse(d.eta) - Date.parse(d.etd)) / 864e5)) : null } else d.iata ||= c?.iata ?? null
    d.source ||= 'Manual Entry'; if (!d.name) { const no = d.voyageNumber || d.flightNumber, a = await place(d.originPort), b = await place(d.destinationPort); d.name = [no && `[${no}]`, d.scac || d.iata || d.carrier?.name, (a || b) && `(${a} → ${b})`].filter(Boolean).join(' ') || 'New Schedule' }
  }
  if (k === 'payment') d.words = inWords(d.amount, d.currency?.name)
  if (k === 'org') d.sameVat = d.vat ? (await col('org').find({ vat: d.vat, _id: { $ne: d._id } }, { projection: { name: 1 } }).limit(5).toArray()).map(o => o.name).join(', ') || null : null // as of the last save
  if (k === 'asset') await computeAsset(d, old)
  if (k === 'charge') { if (d.units === null || d.units === undefined) { const by = ['house', 'master', 'job'].find(p => d[p]); d.units = by && d.basis ? unitsFor(await col(by).findOne({ _id: d[by].id }) || {}, d.basis) : 1 } d.exRate ||= 1; d.amount = round(num(d.units) * num(d.rate) * d.exRate); d.description ||= d.charge?.name || 'Charge'; d.houseMaster = d.house ? (await col('house').findOne({ _id: d.house.id }, { projection: { master: 1 } }))?.master ?? null : null }
  if (k === 'quote') {
    for (const c of d.charges || []) c.amount = round(num(c.units) * num(c.sell))
    const on = (d.charges || []).filter(c => c.include !== false)
    const revenue = total(on, c => c.units * c.sell), cost = total(on, c => c.units * c.buy)
    d.totals = { revenue, cost, profit: round(revenue - cost), margin: revenue ? round((revenue - cost) / revenue * 100) : 0 }
    d.carrierAmounts = !d.multiCarrier ? [] : [...Map.groupBy(on.filter(c => c.carrier), c => c.carrier.id).values()].map(g => {
      const r = total(g, c => c.units * c.sell), b = total(g, c => c.units * c.buy), { carrier, serviceType, incoterm, transitTime } = g[0]
      return { carrier, serviceType, incoterm, transitTime, cost: b, revenue: r, profit: round(r - b), margin: r ? round((r - b) / r * 100) : 0 }
    })
    d.modeAmounts = !d.multimodalShipment ? [] : [...Map.groupBy(on, c => c.legMode || d.transportMode)].map(([mode, g]) => { const r = total(g, c => c.units * c.sell), b = total(g, c => c.units * c.buy); return { mode, cost: b, revenue: r, profit: round(r - b), margin: r ? round((r - b) / r * 100) : 0 } })
  }
  if (k === 'opportunity') for (const p of d.packages || []) { p.totalWeight = round(num(p.count ?? 1) * kg(p)); p.totalVolume = round(num(p.count ?? 1) * m3(p)) }
  if (k === 'mawbStock') {
    const from = Number(d.serial), n = num(d.count), w = String(d.serial ?? '').length; d.used = (d.numbers || []).filter(x => x.status === 'Used').length
    d.toNo = d.serial && n > 0 && Number.isInteger(from) ? String(from + n - 1).padStart(w, '0') : null; d.range = d.toNo ? `${d.serial} to ${d.toNo}` : null
  }
  if (k === 'target') d.name ||= [d.agent?.name, d.from?.slice(0, 7), d.to?.slice(0, 7)].filter(Boolean).join(' ')
  if (d.termsTemplate && !d.termsText) d.termsText = (await col('invoiceTerm').findOne({ _id: d.termsTemplate.id }))?.text ?? null
  if (k === 'rateRequest') { for (const c of d.charges || []) c.amount = round(Math.max(num(c.units) * num(c.buy), num(c.minAmount))); d.total = total(d.charges, c => c.amount); d.words = inWords(d.total, d.currency?.name) }
  if (k === 'proforma' || k === 'bill') {
    const ids = [...new Set((d.lines || []).map(l => l.tax?.id).filter(Boolean))]
    const taxes = new Map((await col('tax').find({ _id: { $in: ids } }).toArray()).map(t => [t._id, t])), kids = [...taxes.values()].flatMap(t => (t.method === 'Group' ? t.children || [] : [])).map(c => c.id).filter(id => !taxes.has(id)); let tax = 0
    if (kids.length) for (const t of await col('tax').find({ _id: { $in: kids } }).toArray()) taxes.set(t._id, t)
    for (const l of d.lines || []) { l.exRate ||= 1; l.qty ??= 1; const r = taxOf(taxes.get(l.tax?.id), round(num(l.qty) * num(l.price) * l.exRate * (1 - Math.min(100, Math.max(0, num(l.disc))) / 100)), num(l.qty) * l.exRate, taxes); l.subtotal = r.net; l.taxAmt = r.tax; l.unitPrice = round(num(l.price) * l.exRate); l.currency ??= d.currency ?? null; tax += r.tax }
    d.untaxed = total(d.lines, l => l.subtotal); d.taxTotal = round(tax)
    const exact = round(d.untaxed + d.taxTotal); if (!old?.booked && !d.reversalOf) d.rounded = await roundingOf(d.cashRounding, exact) // a booked document keeps the rounding it was booked with
    d.total = round(exact + num(d.rounded)); d.paid = total(d.payments, p => p.amount)
    if (k === 'bill') d.tdsTotal = round(d.untaxed * num(d.tdsRate) / 100)
    d.due = round(d.total - d.paid - num(d.tdsTotal))
    const term = d.paymentTerm && !/Note$/.test(d.moveType) ? await col('paymentTerm').findOne({ _id: d.paymentTerm.id }) : null
    if (term && old && d.dueDate === old.dueDate && (d.paymentTerm.id !== old.paymentTerm?.id || (d.date !== old.date && old.dueDate === dueOn(term, old.date)))) d.dueDate = dueOn(term, d.date) ?? d.dueDate
    d.installments = old?.booked && old.installments?.length ? payParts(old.installments, num(d.paid)) : partsOf(term, d) // a booked document keeps the schedule it was booked with
    d.baseCurrency = 'USD'; d.totalCur = !d.currency || d.currency.name === 'USD' ? d.total : round(d.total / (num(d.lines?.[0]?.exRate) || 1)) // ponytail: the rate of the first line stands for the whole document, as in the Unrealized Gain or Loss report
    if (d.gstTax) { d.igst = d.gstTax === 'IGST' ? d.taxTotal : 0; d.cgst = d.gstTax === 'CGST + SGST' ? round(d.taxTotal / 2) : 0; d.sgst = d.gstTax === 'CGST + SGST' ? round(d.taxTotal - d.cgst) : 0 }
    const [open, done] = k === 'bill' ? ['Posted', 'Paid'] : ['Invoiced', 'Paid']; if ([open, done].includes(d.state)) d.state = d.due <= 0 ? done : open // paid follows the money
    d.booked = BOOKED[k].includes(d.state)
  }
  if (k === 'payment') { d.allocated = total(d.allocations, a => a.amount); d.unallocated = d.account || d.refundOf || d.direction === 'Internal Transfer' ? 0 : round(num(d.amount) - d.allocated - num(d.refunded)) }
  if (k === 'journalEntry') d.total = total(d.lines, l => l.debit)
  if (k === 'cass') { const n = r => (d.awbs || []).filter(a => a.result === r).length; d.lineCount = (d.awbs || []).length; d.matched = n('Matched'); d.differences = n('Different amount'); d.missing = n('Not found'); d.total = total(d.awbs, a => a.amount) }
  if (k === 'carrierCharge') d.name ||= [d.carrier?.name, d.charge?.name].filter(Boolean).join(' · ')
  if (k === 'sellTariff' || k === 'buyTariff') d.activeCharges = (d.charges || []).filter(c => c.active !== false).length
  if (k === 'house' || k === 'master') {
    d.teu = total(d.containers, c => num(c.count ?? 1) * num(c.teu)); d.truckCount = (d.trucks || []).length
    d.containerCount = total(d.containers, c => c.count ?? 1); if (k === 'master') d.baseCurrency = 'USD' // all amounts are kept in USD
    if (k === 'house') { d.lastMilestone = (d.milestones || []).filter(m => m.adt).sort((a, b) => a.adt.localeCompare(b.adt)).at(-1)?.event ?? null }
    if (d.autoWeight) {
      const all = d.containers?.length && ['FCL', 'FTL', 'ULD'].includes(d.cargoType) ? d.containers : d.packages || []
      if (!all.length && ['containers', 'packages'].some(x => old?.[x]?.length)) d.packs = d.grossWeight = d.volume = 0 // the lines were cleared, so their totals go too
      if (all.length) { d.packs = total(d.packages?.length ? d.packages : all, x => x.count); d.grossWeight = total(all, kg); d.volume = total(all, m3) }
      d.volumetricWeight = round(num(d.volume) * (DIVISOR[d.transportMode] ? round(1e6 / DIVISOR[d.transportMode]) : d.transportMode === 'AIR' ? 166.67 : d.transportMode === 'ROA' ? 333 : 1000)) // kg per m³, from the cm³ per kg under Freight Masters
      d.chargeable = Math.max(num(d.grossWeight), d.volumetricWeight)
    }
    if (k === 'house') d.hblNo ||= d.hawbNo || d.lrNo || null
  }
  const m = MODELS[k]
  d.display = String(m.prefix ? d.ref : m.simple && d.code && ['port', 'location'].includes(k) ? `${d.name} (${d.code})` : d.name || d.description || `#${d._id}`)
}
function checkRequired(m, d) {
  for (const key of m.required) { const f = m.fields[key], v = d[key]; if ((v === null || v === undefined || v === '') && visible(f.cond, d)) throw new Fail(`${f.label} is required`) }
}
// Checks on what people type; records the system makes itself skip them.
async function checkTyped(k, d, old) {
  const changed = (...ks) => ks.some(x => d[x] !== (old?.[x] ?? undefined) && d[x])
  for (const [a, b, A, B] of [['etd', 'eta', 'ETD', 'ETA'], ['atd', 'ata', 'ATD', 'ATA']]) if (d[a] && d[b] && d[b] < d[a] && changed(a, b)) throw new Fail(`${B} cannot be before ${A}`)
  if (k === 'house' || k === 'master') for (const f of ['atd', 'ata']) if (d[f] > today() && changed(f)) throw new Fail(`${f.toUpperCase()} cannot be in the future. Use ${f === 'atd' ? 'ETD' : 'ETA'} for a planned date.`)
  if ((k === 'house' || k === 'master') && d.transportMode === 'SEA') { // numbers that are already in use or listed under Container Number are accepted as they are
    const before = new Set([...(old?.containers || []), ...(old?.packages || [])].map(x => x.number))
    for (const x of [...(d.containers || []), ...(d.packages || [])]) if (x.number && !before.has(x.number)) { x.number = tidyContainer(x.number); const why = !before.has(x.number) && containerProblem(x.number); if (why && !await col('containerNumber').findOne({ name: x.number })) throw new Fail(`${x.number}: ${why}. If the number really looks like this, add it under Operations, Container Number first.`) }
  }
  if (k === 'org' && d.name && d.name !== old?.name && await col('org').findOne({ name: { $regex: `^\\s*${esc(d.name.trim())}\\s*$`, $options: 'i' }, _id: { $ne: old?._id ?? -1 } })) throw new Fail(`An organization called ${d.name} already exists`)
  if (k === 'lockDate' && d.date > today()) throw new Fail('A lock date cannot be in the future')
  if (k === 'payment' && d.direction === 'Internal Transfer' && (!d.journal || !d.toJournal || d.journal.id === d.toJournal.id)) throw new Fail('Choose two different bank or cash journals for a transfer')
  if (k === 'paymentTerm' && d.terms?.length) { if (d.terms.at(-1).dueType !== 'Balance') throw new Fail('The last line of a payment term must be of the type Balance'); if (d.terms.slice(0, -1).some(l => l.dueType === 'Balance')) throw new Fail('Only the last line of a payment term can be of the type Balance'); if (d.terms.some(l => l.dueType !== 'Balance' && !(num(l.value) > 0)) || total(d.terms, l => (l.dueType === 'Percent' ? num(l.value) : 0)) > 100) throw new Fail('Give every part a value above zero. The percentages may not add up to more than 100.') }
  if (k === 'journalEntry' && d.journal) { const j = await col('journal').findOne({ _id: d.journal.id }), types = j?.allowedTypes || [], ids = (j?.allowedAccounts || []).map(a => a.id); if (types.length || ids.length) for (const l of d.lines || []) if (l.account && !ids.includes(l.account.id) && !types.includes((await col('account').findOne({ _id: l.account.id }))?.accType)) throw new Fail(`${l.account.name} is not allowed in the journal ${j.name}`) }
  if (k === 'etlRun' && old?.ranOn && d.mapping?.id !== old.mapping?.id) throw new Fail('This operation was executed. Create a new one for another mapping.')
  if (k === 'financeReport') sectionValues(d.sections || [], () => 0)
  if (k === 'productSpec' && d.json) try { JSON.parse(d.json) } catch { throw new Fail('The specification is not valid JSON') }
  if (k === 'tax' && d.method === 'Group') { if (!d.children?.length) throw new Fail('Choose the taxes in this group'); if (await col('tax').findOne({ _id: { $in: d.children.map(c => c.id) }, method: 'Group' })) throw new Fail('A group cannot contain another group') }
  for (const f of k === 'tax' ? ['split', 'refundSplit'] : []) if (d[f]?.length) { if (d[f].some(l => !l.account || !(num(l.percent) > 0))) throw new Fail('Give every line of the tax distribution an account and a percentage above zero'); if (Math.abs(total(d[f], l => l.percent) - 100) > 0.01) throw new Fail('The percentages of a tax distribution must add up to 100') }
  if (k === 'group') for (const r of d.rules || []) { const f = r.model && r.op && MODELS[r.model].fields[r.field]; if (!f || ['tags', 'rels', 'password'].includes(f.type)) throw new Fail(`Record rule "${r.name || r.field || ''}": choose a record type, a condition and a field name such as ${Object.keys(MODELS[r.model]?.fields || { customer: 1 })[0]}`); if (!['set', 'unset'].includes(r.op) && !r.value) throw new Fail(`Record rule "${r.name || r.field}": enter a value`); if (['num', 'money'].includes(f.type) && r.value && !Number.isFinite(+r.value)) throw new Fail(`Record rule "${r.name || r.field}": the value must be a number`) }
  if (k === 'setting') { const first = SETTINGS.find(s => s[0] === d.code)?.[3], v = String(d.value ?? '').trim(); if (/^(Yes|No)$/.test(first) && !/^(Yes|No)$/.test(v)) throw new Fail('Enter Yes or No'); if (/^\d+$/.test(first) && !(v !== '' && num(v) >= 0 && Number.isFinite(+v))) throw new Fail('Enter a number of zero or more'); d.value = v }
  if (k === 'webhook' && !/^https?:\/\/\S+$/.test(d.url || '')) throw new Fail('The address must start with http:// or https://')
  if (k === 'connection') {
    if (!/^[A-Z0-9_]{2,30}$/.test(d.code || '')) throw new Fail('The short code may have capital letters, digits and _ only. It is part of the key names in .env.')
    if (await col('connection').findOne({ code: d.code, _id: { $ne: old?._id ?? -1 } })) throw new Fail(`The short code ${d.code} is already used`)
    for (const f of ['baseUrl', 'tokenUrl']) if (d[f] && !(URL.canParse(d[f]) && (d[f].startsWith('https://') || process.env.WEBHOOK_ALLOW_PRIVATE === '1'))) throw new Fail('An address must start with https://')
    if (d.headerName && !/^[\w-]{1,60}$/.test(d.headerName)) throw new Fail('A header name has letters, digits and - only'); if (d.kind === LINK.TRACK && !d.carrier) throw new Fail('Choose the carrier this tracking connection belongs to')
  }
  if (k === 'reportSchedule' && d.sftp && changed('sftp') && (await col('connection').findOne({ _id: d.sftp.id }))?.kind !== LINK.SFTP) throw new Fail(`${d.sftp.name} is not an SFTP connection`)
  const no = k === 'master' ? 'mbl' : k === 'house' && d.directShipment ? 'masterNo' : null
  if (no && d.transportMode === 'AIR' && changed(no)) await checkMawb(k, d, d[no])
}
// Works out the sections of a finance report. `base` gives the balance of the accounts a section names; a formula adds and subtracts other sections by code.
export function sectionValues(sections, base) {
  const by = new Map(), open = new Set(), done = new Map()
  for (const s of sections) if (s.code) { if (by.has(s.code)) throw new Fail(`The section code ${s.code} is used twice`); by.set(s.code, s) }
  const value = s => {
    if (done.has(s)) return done.get(s); const f = (s.formula || 'sum').trim(), name = s.name || s.code; if (open.has(s)) throw new Fail(`The formula of ${name} leads back to itself`)
    if (!/^[+-]?\s*\w+(\s*[+-]\s*\w+)*$/.test(f)) throw new Fail(`${name}: a formula is sum, -sum, or section codes with + and - between them, for example INC - EXP`)
    open.add(s); let v = 0
    for (const [, sign, word] of f.matchAll(/([+-]?)\s*(\w+)/g)) { if (word !== 'sum' && !by.has(word)) throw new Fail(`${name}: there is no section with the code ${word}`); v += (sign === '-' ? -1 : 1) * (word === 'sum' ? base(s) : value(by.get(word))) }
    open.delete(s); done.set(s, round(v)); return round(v)
  }
  return sections.map(value)
}
async function checkMawb(k, d, no) {
  const [, serial, digit] = /^\d{3}-?(\d{7})(\d)$/.exec(no) || []
  if (!serial) throw new Fail('A MAWB number has 3 digits for the airline and 8 more, for example 176-12345675')
  if (Number(serial) % 7 !== +digit) throw new Fail(`${no} is not a valid MAWB number: the check digit should be ${Number(serial) % 7}`)
  for (const [x, f] of [['master', 'mbl'], ['house', 'masterNo']]) { const hit = await col(x).findOne({ [f]: no, state: { $ne: 'Cancelled' }, ...(x === k ? { _id: { $ne: d._id ?? -1 } } : {}) }); if (hit) throw new Fail(`${no} is already used on ${hit.ref}`) }
  const stock = await col('mawbStock').findOne({ numbers: { $elemMatch: { number: no, status: 'Used', 'master.id': { $ne: k === 'master' ? d._id ?? -1 : -1 } } } }); if (stock) throw new Fail(`${no} is already used in ${stock.name}`)
}
async function makeRef(m, d) {
  if (!m.prefix) return
  const [y, mo] = (d.date || today()).split('-')
  let pat = (typeof m.prefix === 'function' ? m.prefix(d) : m.prefix).replace('{y}', y).replace('{m}', mo)
  const type = { 'Credit Note': 'Sales', 'Debit Note': 'Purchase' }[d.moveType]; let shared = false
  if (type) { // notes have their own numbers unless the journal says otherwise
    const j = d.journal ? await col('journal').findOne({ _id: d.journal.id }) : await col('journal').findOne({ type, active: { $ne: false }, 'company.id': { $in: [d.company?.id, null] } }, { sort: { company: -1, _id: 1 } })
    if (j?.creditSequence === false) { shared = true; pat = pat.slice(1) }
  }
  const n = await nextId('ref:' + (shared && m.key === 'proforma' ? `INV/${y}` : m.key === 'bill' || d.moveType === 'Credit Note' ? pat : m.key)) // INV/year is also the counter of the tax invoices
  d.ref = pat.replace(/\{n(\d)\}/, (_, w) => String(n).padStart(+w, '0'))
}

// ---------- records ----------
export const chat = (k, id, user, type, text, extra = {}) => db.collection('chatter').insertOne({ model: k, id, type, text, user: user?.name || 'System', at: new Date().toISOString(), ...extra })

const inCompany = (m, user, d, old) => { if (user?.only && m.fields.company && d.company && d.company.id !== old?.company?.id && !user.only.includes(d.company.id)) throw new Fail(`You do not work for ${d.company.name}`, 403) }
export async function create(k, body, user, { internal = false, quiet = false, bulk = false } = {}) {
  const m = model(k), d = clean(m, body, internal)
  await resolveRels(m, d)
  for (const [f, v] of Object.entries(defaultsFor(m))) d[f] ??= v
  if (m.states) d.state = internal && m.states.includes(body.state) ? body.state : m.initial || m.states[0]
  if (m.dateField && m.dateField === 'date') d.date ||= today()
  if (m.fields.company && !d.company && user?.company && k !== 'connection' && !d.companies?.length) d.company = user.company // a connection without a company serves all of them, and a user starts in an allowed one
  for (const f of ['salesAgent', 'responsible', 'raisedBy', 'assignedTo']) if (m.fields[f] && !d[f] && user?._id && !user.api && !PORTAL_ROLES.includes(user.role)) d[f] = { id: user._id, name: user.name }
  for (const f of Object.values(m.fields)) if (f.type === 'radio' && !d[f.key]) d[f.key] = listEntries(f.opt)[0][0]
  if (k === 'charge') await guardCharge(null, d)
  if (k === 'bill') d.moveType = internal && body.moveType || 'Bill'
  if (k === 'proforma') d.moveType = internal && body.moveType || 'Pro Forma'
  if (k === 'user') await userRules(d, null)
  checkRequired(m, d); if (!internal) { inCompany(m, user, d); await checkTyped(k, d) }
  d._id = await nextId('id:' + k); d.rev = 1; d.createdAt = body.createdAt && internal ? body.createdAt : now()
  d.followers = user ? [user.name] : []
  for (const f of prepare) await f(k, d, user)
  await makeRef(m, d); await compute(k, d); await guardLock(k, d)
  await col(k).insertOne(d)
  if (!quiet) await chat(k, d._id, user, 'log', `${m.one} created`)
  if (!bulk) await after(k, d)
  return d
}

export async function update(k, id, body, user, { internal = false, note } = {}) {
  const m = model(k), old = await get(k, id)
  if (!internal && LOCKED[k]?.includes(old.state)) throw new Fail(`${old.display} is ${old.state.toLowerCase()} and cannot be edited`, 409)
  if (!internal && body.rev !== undefined && body.rev !== old.rev) throw new Fail('Someone else changed this record. Reload it, then make your change again.', 409)
  const patch = clean(m, body, internal)
  await resolveRels(m, patch)
  const d = { ...old, ...patch }
  if (internal) for (const key of ['state', 'fin', 'houseCount']) if (key in body) d[key] = body[key]
  if (k === 'charge') await guardCharge(internal ? null : old, d)
  if (k === 'user') await userRules(d, old)
  checkRequired(m, d); if (!internal) { inCompany(m, user, d, old); await checkTyped(k, d, old) } await compute(k, d, old); await guardLock(k, d, old)
  d.rev = old.rev + 1; d.updatedAt = now()
  const r = await col(k).replaceOne({ _id: old._id, rev: old.rev }, d)
  if (!r.matchedCount) throw new Fail('Someone else changed this record. Reload it, then make your change again.', 409)
  const show = v => (v && typeof v === 'object' ? (Array.isArray(v) ? v.map(x => x?.name ?? x).join(', ') : v.name) : v === true ? 'Yes' : v === false ? 'No' : v ?? '')
  const changes = [...Object.values(m.fields), SYSTEM.state].filter(f => f.type !== 'password' && show(old[f.key]) !== show(d[f.key])).map(f => { const say = v => (f.type === 'image' && v ? 'Picture' : show(v)); return { label: f.label, from: say(old[f.key]), to: say(d[f.key]) } }).slice(0, 30)
  if (note || changes.length) await chat(k, d._id, user, 'log', note || 'Updated', { changes })
  await after(k, d, old)
  return d
}
export async function get(k, id) {
  model(k)
  const d = await col(k).findOne({ _id: Number(id) })
  if (!d) throw new Fail('This record does not exist or was deleted', 404)
  return d
}
export async function remove(k, id, user) {
  const d = await get(k, id)
  if (LOCKED[k]?.includes(d.state)) throw new Fail(`${d.display} is ${d.state.toLowerCase()} and cannot be deleted`, 409)
  if (k === 'user' && d._id === user._id) throw new Fail('You cannot delete your own account')
  await guardLock(k, null, d)
  if (k === 'charge' && (d.proforma || d.bill)) throw new Fail('This charge is already on an invoice or bill', 409)
  const uses = await Promise.all(Object.values(MODELS).flatMap(m => Object.values(m.fields).filter(f => f.type === 'rel' && f.opt === k).map(async f => [m.label, await col(m.key).countDocuments({ [f.key + '.id']: d._id }, { limit: 100 })])))
  const used = uses.filter(u => u[1])
  if (used.length) throw new Fail(`Still used by ${used.slice(0, 3).map(u => `${u[1]} ${u[0]}`).join(', ')}. Remove those links first.`, 409)
  await col(k).deleteOne({ _id: d._id })
  await Promise.all([db.collection('chatter').deleteMany({ model: k, id: d._id }), k === 'user' && db.collection('sessions').deleteMany({ user: d._id })])
  await audit('Record deleted', `${MODELS[k].one} ${d.display}`, user?.name || 'System')
  await after(k, d, d)
}
export const audit = async (event, name, who, ip) => db.collection('m_auditLog').insertOne({ _id: await nextId('id:auditLog'), rev: 1, event, name, who, ip, createdAt: now(), display: event })

async function guardCharge(old, d) {
  if (old && (old.proforma || old.bill)) throw new Fail('This charge is already on an invoice or bill', 409)
  if ([d.house, d.master, d.job].filter(Boolean).length !== 1) throw new Fail('Link the charge to one house shipment, master shipment or service job')
}
async function userRules(d, old) {
  d.email = d.email?.toLowerCase()
  if (d.timezone) try { new Intl.DateTimeFormat('en', { timeZone: d.timezone }) } catch { throw new Fail(`"${d.timezone}" is not a time zone. Use a name like Asia/Dubai.`) }
  if (await col('user').findOne({ email: d.email, _id: { $ne: old?._id ?? -1 } })) throw new Fail('Another user already has this email')
  if (PORTAL_ROLES.includes(d.role)) { if (!d.org) throw new Fail(`Choose the ${d.role.toLowerCase()} this portal account belongs to`); d.rights = [] } else d.org = null
  if (d.companies?.length) { d.company ||= d.companies[0]; if (!d.companies.some(c => c.id === d.company.id)) throw new Fail('The default company must be one of the allowed companies') }
  if (d.approver && d.approver.id !== old?.approver?.id && !(await col('user').findOne({ _id: d.approver.id }))?.approvalAuthority) throw new Fail(`${d.approver.name} is not marked as an approval authority`)
  if (d.password) { if (d.password.length < 8 || !/[a-z]/i.test(d.password) || !/\d/.test(d.password)) throw new Fail('Use at least 8 characters for the password, with letters and numbers'); d.passwordOn = today(); d.pass = hash(d.password); if (old) await Promise.all(['sessions', 'resets'].map(c => db.collection(c).deleteMany({ user: old._id }))) }
  delete d.password
  if (old?.role === 'Administrator' && old.active && (d.role !== 'Administrator' || !d.active) && await col('user').countDocuments({ role: 'Administrator', active: true }) < 2) throw new Fail('Keep at least one active administrator')
  if (old && !d.active) await db.collection('sessions').deleteMany({ user: old._id })
}

// Keep money and counts on the parent documents right after any change that affects them.
async function after(k, d, old) {
  const parents = new Set()
  if (['charge', 'proforma', 'bill'].includes(k)) for (const x of [d, old]) for (const p of ['house', 'master', 'job']) if (x?.[p]) parents.add(p + ':' + x[p].id)
  for (const p of parents) { const [pk, id] = p.split(':'); await refreshFin(pk, +id) }
  if (k === 'house' && old && old !== d && old.master?.id !== d.master?.id) await col('charge').updateMany({ 'house.id': d._id }, { $set: { houseMaster: d.master ?? null } })
  if (k === 'house' || k === 'master') await syncContainers(d, old)
  if (k === 'house') for (const id of new Set([d.master?.id, old?.master?.id].filter(Boolean))) await col('master').updateOne({ _id: id }, { $set: { houseCount: await col('house').countDocuments({ 'master.id': id }) } })
  if (k === 'master' && old && old !== d && !!old.invoiceFromMaster !== !!d.invoiceFromMaster) for (const h of await col('house').find({ 'master.id': d._id }).toArray()) await refreshFin('house', h._id)
  for (const h of hooks) await h(k, d, old)
}
// The container list follows the container numbers typed on house and master shipments.
async function syncContainers(d, old) {
  const rows = x => [...(x?.containers || []), ...(x?.packages || [])].filter(c => c.number)
  if (old && old !== d && JSON.stringify(rows(old)) === JSON.stringify(rows(d))) return
  for (const name of new Set([...rows(d), ...rows(old)].map(c => c.number.trim()))) {
    const uses = async k => (await col(k).find({ $or: [{ 'containers.number': name }, { 'packages.number': name }] }).toArray()).flatMap(x => rows(x).filter(c => c.number.trim() === name).map(c => ({ [k]: link(x), type: x.containers?.includes(c) ? c.type : null, sealNumber: c.sealNumber, count: c.count, teu: c.teu })))
    const [housePackages, masterPackages, have] = await Promise.all([uses('house'), uses('master'), col('containerNumber').findOne({ name })]), linked = housePackages.length + masterPackages.length
    const body = { housePackages, masterPackages, linked }
    if (have) await update('containerNumber', have._id, { ...body, ...(have.state === 'Returned' ? {} : { state: linked ? 'In Use' : 'Available' }) }, null, { internal: true })
    else if (linked) await create('containerNumber', { ...body, name, state: 'In Use' }, null, { internal: true, quiet: true })
  }
}
// Freight Masters change the drop-down lists of the whole program.
export async function syncLists() { applyLists(Object.fromEntries(await Promise.all([...Object.keys(MASTER_LIST), 'uom', 'volumetric'].map(async k => [k, await col(k).find().sort({ _id: 1 }).toArray()])))) }
hooks.push(async k => { if (MASTER_LIST[k] || k === 'uom' || k === 'volumetric') await syncLists() })
// One at a time, so the last refresh always sees every earlier write.
let finQueue = Promise.resolve()
export const refreshFin = (k, id) => { const r = finQueue.then(() => refresh(k, id)); finQueue = r.catch(() => {}); return r }
async function refresh(k, id) {
  const by = { [k + '.id']: id }
  const [ch, docs, bills, doc] = await Promise.all([col('charge').find(by).toArray(), col('proforma').find({ ...by, state: { $ne: 'Cancel' } }).toArray(), col('bill').find({ ...by, state: { $ne: 'Cancelled' } }).toArray(), col(k).findOne({ _id: id })])
  if (!doc) return
  const pf = docs.filter(d => d.booked), bl = bills.filter(d => d.booked), rev = ch.filter(c => c.kind === 'revenue'), cost = ch.filter(c => c.kind === 'cost'), sign = b => (/Note$/.test(b.moveType) ? -1 : 1)
  const viaMaster = k === 'house' && doc.master && !!(await col('master').findOne({ _id: doc.master.id }))?.invoiceFromMaster // the master invoices for this house
  const fin = { estRev: total(rev, c => c.amount), estCost: total(cost, c => c.amount), actRev: total(pf, p => sign(p) * p.untaxed), actCost: total(bl, b => sign(b) * b.untaxed), dueRev: total(pf, p => sign(p) * p.due), paidRev: total(pf, p => sign(p) * p.paid), paidCost: total(bl, b => sign(b) * b.paid), dueCost: total(bl, b => sign(b) * b.due), uninvoiced: viaMaster ? 0 : rev.filter(c => !c.proforma).length, unbilled: cost.filter(c => !c.bill).length,
    margin: 0, marginPct: 0, recMargin: 0, recMarginPct: 0, toApprove: docs.length - pf.length, notInvoiced: pf.filter(p => p.moveType === 'Pro Forma' && !p.invoiced).length, toPost: bills.length - bl.length, charges: ch.length + docs.length + bills.length }
  fin.margin = round(fin.estRev - fin.estCost); fin.marginPct = fin.estRev ? round(fin.margin / fin.estRev * 100) : 0; fin.recMargin = round(fin.paidRev - fin.paidCost); fin.recMarginPct = fin.paidRev ? round(fin.recMargin / fin.paidRev * 100) : 0
  const billing = !fin.charges ? 'No charges' : fin.uninvoiced || fin.toApprove || fin.notInvoiced ? 'Invoice pending' : fin.unbilled || fin.toPost ? 'Bill pending' : fin.dueRev > 0 || fin.dueCost > 0 ? 'Payment pending' : 'Settled'
  await col(k).updateOne({ _id: id }, { $set: { fin, billing } })}

// ---------- search ----------
const OPS = { is: v => v, not: v => ({ $ne: v }), has: v => ({ $regex: esc(v), $options: 'i' }), gte: v => ({ $gte: v }), lte: v => ({ $lte: v }), set: () => ({ $nin: [null, '', false] }), unset: () => ({ $in: [null, '', false] }) }
const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export function tokens(o, user) {
  return JSON.parse(JSON.stringify(o, (_, v) => (v === '$me' ? user._id : v === '$today' ? today() : v === '$month' ? { $regex: '^' + today().slice(0, 7) } : v)))
}
const path = (f, key) => (f.type === 'rel' ? key + '.name' : key)
export const anywhere = (m, q) => ({ $or: ['ref', 'state', ...Object.values(m.fields).filter(f => ['text', 'area', 'email', 'rel', 'sel', 'tags'].includes(f.type)).map(f => path(f, f.key))].map(p => ({ [p]: { $regex: esc(q), $options: 'i' } })) })
export function condition(m, { field, op, value }) {
  const f = Object.hasOwn(m.fields, field) || Object.hasOwn(SYSTEM, field) ? fieldOf(m, field) : null
  if (!f || f.seek || !Object.hasOwn(OPS, op)) throw new Fail('Unknown filter')
  if (op === 'has' && ['sel', 'radio'].includes(f.type)) { const w = String(value ?? '').toLowerCase(); return { [field]: { $in: listEntries(f.opt).filter(([c, l]) => `[${c}] ${l}`.toLowerCase().includes(w)).map(e => e[0]) } } } // finds the word on the screen, not only the code
  const v = ['num', 'money'].includes(f.type) ? Number(value) : f.type === 'bool' ? value === true || value === 'true' : String(value ?? '')
  return { [path(f, field)]: OPS[op](v) }
}
// The shipment, service job and files of a quote are kept on those records, so a search by them looks there.
async function linkedTo({ field, op = 'has', value }) {
  const [k, f] = field === 'houseBl' ? ['house', 'hblNo'] : ['job', 'ref'], got = await col(k).find({ $and: [{ quote: { $ne: null } }, { [f]: condition(MODELS.house, { field: 'hblNo', op, value }).hblNo }] }, { projection: { quote: 1 } }).toArray()
  return { _id: { $in: got.map(x => x.quote.id) } }
}
// A search that may look beyond the record: everywhere, its containers, or the records linked to it.
const wide = (m, c) => SYSTEM[c?.field]?.seek || (m.key === 'quote' && ['houseBl', 'jobNo'].includes(c?.field)) || (m.key === 'house' && c?.field === 'masterNo')
export async function facet(m, { field, op = 'has', value }) {
  const like = () => condition(MODELS.house, { field: 'hblNo', op, value }).hblNo, any = (...fs) => ({ $or: fs.map(f => ({ [f]: like() })) })
  if (field === '*') return anywhere(m, String(value ?? ''))
  if (m.key === 'master' && field === 'containers.number') return { [field]: like() }
  if (m.key === 'quote' && ['houseBl', 'jobNo'].includes(field)) return linkedTo({ field, op, value })
  if (m.key === 'house' && field === 'masterNo') { const ids = await col('master').distinct('_id', { mbl: like() }); return { $or: [...any('masterNo', 'mblRef', 'mawbRef').$or, { 'master.id': { $in: ids } }] } } // most shipments have it on their master
  if (m.key === 'master' && field === 'houses') { const h = await col('house').find({ $and: [{ master: { $ne: null } }, any('ref', 'hblNo', 'hawbNo')] }, { projection: { master: 1 } }).toArray(); return { _id: { $in: h.map(x => x.master.id) } } }
  if (['house', 'job'].includes(m.key) && field === 'invoices') { const p = await col('proforma').find({ $and: [{ [m.key]: { $ne: null } }, any('ref', 'invoiceNo')] }, { projection: { [m.key]: 1 } }).toArray(); return { _id: { $in: p.map(x => x[m.key].id) } } }
  return condition(m, { field, op, value })
}
async function addLinks(rows, user) {
  const ids = rows.map(r => r._id), of = k => col(k).find(buildQuery(MODELS[k], {}, user, { 'quote.id': { $in: ids } }), { projection: { ref: 1, hblNo: 1, quote: 1 } }).toArray()
  const [h, j, files] = await Promise.all([of('house'), of('job'), db.collection('files').distinct('id', { model: 'quote', id: { $in: ids } })]), names = (ds, id, f) => ds.filter(d => d.quote.id === id).map(d => d[f]).filter(Boolean).join(', ')
  for (const r of rows) Object.assign(r, { houseBl: names(h, r._id, 'hblNo'), jobNo: names(j, r._id, 'ref'), hasDocs: files.includes(r._id) ? 'Yes' : 'No' })
}
async function addNext(m, rows) { // the first open activity of each row, and the number of records that belong to it
  if (m.counted) { const [, k, by] = m.counted, n = new Map((await col(k).aggregate([{ $match: { [by + '.id']: { $in: rows.map(r => r._id) } } }, { $group: { _id: `$${by}.id`, n: { $sum: 1 } } }]).toArray()).map(x => [x._id, x.n])); for (const r of rows) r.counted = n.get(r._id) || 0 }
  if (!m.views?.includes('activity')) return
  const next = new Map(); for (const a of await col('activity').find({ docModel: m.key, docId: { $in: rows.map(r => r._id) }, state: 'Open' }).sort({ dueDate: -1 }).toArray()) next.set(a.docId, a)
  for (const r of rows) { const a = next.get(r._id); if (a) r.nextActivity = [a.dueDate, a.name].filter(Boolean).join(' ') }
}
// `extra` is a ready query from the server itself, never from the browser.
export function buildQuery(m, { q, named = [], custom = [], domain = {}, company } = {}, user, extra) {
  const and = extra ? [extra] : []
  if (q) and.push(anywhere(m, q))
  if (m.fields.archived && !named.includes('Archived') && !custom.some(c => c.field === 'archived')) and.push({ archived: { $ne: true } })
  for (const n of named) { const f = m.filters.find(x => x[0] === n); if (f) and.push(tokens(f[1], user)) }
  and.push(...custom.map(c => condition(m, c)))
  if (user?.access?.[m.key]?.read === false) and.push({ _id: -1 })
  if (user?.rules?.[m.key]) and.push({ $or: user.rules[m.key].map(rs => ({ $and: rs.map(r => condition(m, { ...r, value: r.value === '$me' ? user.name : r.value })) })) }) // each group shows its own part
  if (user?.only) {
    if (m.key === 'company') and.push({ _id: { $in: user.only } }); else if (m.fields.company) and.push({ 'company.id': { $in: [...user.only, null] } })
    else for (const f of Object.values(m.fields)) if (f.type === 'rel' && user.outside[f.opt]?.length) and.push({ [f.key + '.id']: { $nin: user.outside[f.opt] } })
    if (m.key === 'activity') and.push(...Object.entries(user.outside).map(([docModel, l]) => ({ $nor: [{ docModel, docId: { $in: l } }] })))
  }
  for (const [k, v] of Object.entries(domain)) {
    const base = k.replace(/\.id$/, ''), [line, c] = base.split('.'), f = fieldOf(m, base) || (m.lines[line]?.cols || []).find(x => x.key === c)
    if (!f || v === Object(v)) throw new Fail('Unknown filter')
    and.push({ [k]: v })
  }
  if (few(company) && m.fields.company) and.push({ 'company.id': { $in: [...few(company), null] } })
  return and.length ? { $and: and } : {}
}
export async function search(k, opt, user, extra) {
  const m = model(k), far = c => wide(m, c)
  if (opt.custom?.some(far)) { extra = { $and: [...(extra ? [extra] : []), ...await Promise.all(opt.custom.filter(far).map(c => facet(m, c)))] }; opt = { ...opt, custom: opt.custom.filter(c => !far(c)) } }
  const where = buildQuery(m, opt, user, extra), limit = Math.min(num(opt.limit) || 40, 5000), skip = Math.max(0, num(opt.skip))
  const sf = opt.sort && fieldOf(m, opt.sort.field), sort = sf ? { [path(sf, opt.sort.field)]: opt.sort.dir === -1 ? -1 : 1, _id: -1 } : m.simple ? { ...(m.fields.sequence && { sequence: 1 }), name: 1 } : { _id: -1 }
  const proj = { projection: { pass: 0, keyHash: 0, secret: 0, ...Object.fromEntries(Object.values(m.fields).filter(f => f.type === 'image').map(f => [f.key, 0])) } }, find = (w, n, s = 0) => col(k).find(w, proj).sort(sort).skip(s).limit(n).toArray()
  if (opt.groupBy) {
    const f = fieldOf(m, opt.groupBy); if (!f) throw new Fail('Unknown group')
    const p = path(f, opt.groupBy); let vals = await col(k).distinct(p, where)
    const slice = ['date', 'dt'].includes(f.type)
    if (slice) vals = [...new Set(vals.filter(Boolean).map(v => v.slice(0, 7)))].sort().reverse()
    if (opt.groupBy === 'state') vals = m.states.filter(s => opt.allGroups || vals.includes(s))
    if (f.type !== 'tags' && opt.groupBy !== 'state' && !vals.includes(null) && await col(k).countDocuments({ $and: [where, { [p]: null }] }, { limit: 1 })) vals.push(null)
    if (f.type === 'tags') vals = [null, ...vals.filter(Boolean)]
    const groups = await Promise.all(vals.slice(0, 60).map(async v => {
      const w = { $and: [where, v === null && f.type === 'tags' ? { $or: [{ [p]: null }, { [p]: { $size: 0 } }] } : { [p]: slice && v ? { $regex: '^' + v } : v }] }
      const [count, rows] = await Promise.all([col(k).countDocuments(w), find(w, Math.min(limit, 40))])
      return { value: v, count, rows }
    }))
    if (k === 'quote') await addLinks(groups.flatMap(g => g.rows), user); await addNext(m, groups.flatMap(g => g.rows))
    return { groups: groups.filter(g => g.count || opt.allGroups), total: await col(k).countDocuments(where) }
  }
  const [rows, count] = await Promise.all([find(where, limit, skip), col(k).countDocuments(where)])
  if (k === 'quote') await addLinks(rows, user); await addNext(m, rows)
  return { rows, total: count }
}
