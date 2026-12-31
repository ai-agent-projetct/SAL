// Checks of import undo, Word templates, groups, price lists, variants, tax splits, card reservations, settings and languages: node server/test-more.js
import assert from 'node:assert/strict'
import { Binary } from 'mongodb'
import { MODELS, SETTINGS, addressFor } from '../shared/schema.js'
import { applyGroups, guardRecord, limited } from './access.js'
import { importRows, runAction } from './actions.js'
import { buildQuery, create, few, get, model, search, today, addDays, update } from './core.js'
import { close, col, connect, db } from './db.js'
import { fill, sample, unzip, zip } from './docx.js'
import { closeTaxes, languageOf, printWord, wordReports } from './more.js'
import { canSave, payDummy, savedFor } from './pay.js'
import { analyticBalance, entriesOf, journal, priceOf, report } from './reports.js'
import { indexes, seed } from './seed.js'
import { topUp } from './topup.js'
import { saveReport } from './jobs.js'
import { askReset, usePassword } from './reset.js'
import { dueOn } from './core.js'
import './setup.js'
import { readTalk, sayIn, startTalk, talksOf } from './talk.js'
import { verify } from './core.js'
import { checkDigit } from '../shared/container.js'
import { openXlsx, toXlsx } from '../shared/xlsx.js'
import { parseCsv, plainCsv } from '../shared/csv.js'

let n = 0, all = 0
const ok = async (name, fn) => { all++; try { await fn(); n++; console.log('ok  ', name) } catch (e) { process.exitCode = 1; console.log('FAIL', name, '\n    ', e.stack.split('\n').slice(0, 5).join('\n     ')) } }
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.02, `${a} vs ${b}`), text = b => unzip(b).get('word/document.xml').toString()

await ok('Word files: split fields, repeated rows, escaping, damaged files', () => {
  const p = s => `<w:p><w:r><w:t>${s}</w:t></w:r></w:p>`, doc = x => zip(new Map([['word/document.xml', Buffer.from(`<w:document><w:body>${x}</w:body></w:document>`)]])), rows = k => k === 'lines' && [{ a: '1' }, { a: '2' }].map(r => c => r[c]), v = k => ({ who: 'A & <B>', two: 'x\ny' })[k] ?? ''
  const out = text(fill(doc('<w:p><w:r><w:t>To {{w</w:t></w:r><w:r><w:t>ho}}, hi</w:t></w:r></w:p>' + p('{{ two }}{{none}}') + `<w:tbl><w:tr>${p('Head')}</w:tr><w:tr>${p('{{lines.a}}')}</w:tr></w:tbl>`), v, rows))
  assert.match(out, /To A &amp; &lt;B&gt;<\/w:t><\/w:r><w:r><w:t[^>]*>, hi/); assert.match(out, />x<\/w:t><w:br\/><w:t[^>]*>y</); assert.doesNotMatch(out, /\{\{/); assert.equal(out.match(/<w:tr>/g).length, 3)
  assert.throws(() => unzip(Buffer.from('not a zip')), /not a Word file/); const cut = doc(p('x')); assert.throws(() => unzip(cut.subarray(30)), /not a Word file/)
})

await connect({ memory: true, name: 'more' }); await indexes(); await seed('test-only-pass1', 0.2)
const admin = await col('user').findOne({ role: 'Administrator' }), act = (k, d, key, p = {}, u = admin) => runAction(k, d._id ?? d, key, p, u), org = await col('org').findOne({ partyTypes: 'Customer' }), usd = await col('currency').findOne({ code: 'USD' })
const invoice = async (price, more = {}) => { const d = await create('proforma', { customer: org._id, date: today(), currency: usd._id, lines: [{ description: 'Test', qty: 1, price, exRate: 1 }], ...more }, admin); await act('proforma', d, 'approveInvoice'); return get('proforma', d._id) }
const setTo = async (code, value) => { const s = await col('setting').findOne({ code }); await update('setting', s._id, { value }, admin) }, balanced = async () => near((await journal()).reduce((s, e) => s + e.debit - e.credit, 0), 0)

await ok('imports: discrepancies, masters, children first, undo keeps changed records', async () => {
  const cols = fs => fs.map(([source, field]) => ({ source, field })), m = await create('mapping', { name: 'Orgs', model: 'org' }, admin), kid = await create('mapping', { name: 'Goods', model: 'commodity', columns: cols([['Good', 'name']]) }, admin)
  await act('mapping', m, 'scan', { csv: 'Name,Land,Good\nUndo One,UAE-X,Marble\nUndo Two,Atlantis,Marble\nUndo Three,UAE-X,Glass' }); const land = await col('country').findOne()
  await update('mapping', m._id, { columns: cols([['Name', 'name'], ['Land', 'country']]), values: [{ field: 'Country', from: 'uae-x', to: land.name }], children: [{ mapping: kid._id }] }, admin)
  const before = await col('org').countDocuments(); await act('mapping', m, 'checkData'); let d = await get('mapping', m._id); assert.equal(d.problems.length, 1); assert.equal(d.problems[0].row, 2); assert.equal(await col('org').countDocuments(), before)
  const r = await act('mapping', m, 'runImport'), run = await get('etlRun', +r.open.split('/')[2]); assert.equal(run.created, 4); assert.equal(run.failed, 1); assert.equal(await col('commodity').countDocuments({ name: 'Marble' }), 1)
  assert.ok((await report('grandDiscrepancyReport', { from: today(), to: today() })).rows.some(x => x.value === 'Atlantis'))
  const one = await col('org').findOne({ name: 'Undo One' }); await update('org', one._id, { email: 'a@b.example' }, admin); await act('etlRun', run, 'revokeRun'); assert.equal(await col('org').countDocuments(), before + 1); assert.equal(await col('commodity').countDocuments({ name: 'Marble' }), 0); d = await get('etlRun', run._id); assert.match(d.kept, /changed after the import/); assert.equal(d.revokedOn ?? null, null)
  await act('mapping', m, 'createMasters'); assert.ok(await col('country').findOne({ name: 'Atlantis' })); await assert.rejects(act('mapping', m, 'createMasters'), /Nothing is missing/); assert.match((await act('mapping', m, 'downloadTemplate')).download.text, /Name/)
})

await ok('Word templates print a real record, only for allowed companies', async () => {
  const r = await create('docReport', { name: 'Offer', model: 'Quote', active: true, terms: 'Pay soon' }, admin), q = await col('quote').findOne({ 'charges.0': { $exists: true } }); await assert.rejects(printWord(r, 'quote', q), /no Word file/)
  await act('docReport', r, 'sampleTemplate'); const got = text((await printWord(await get('docReport', r._id), 'quote', q, 'Pay now')).data); assert.ok(got.includes(q.ref)); assert.ok(got.includes('Pay now')); assert.doesNotMatch(got, /\{\{/); assert.equal((await wordReports('quote', q)).some(x => x.id === r._id), true)
  const other = await col('company').findOne({ _id: { $ne: q.company?.id } }); await update('docReport', r._id, { companies: [other._id] }, admin); assert.equal((await wordReports('quote', q)).some(x => x.id === r._id), false)
  assert.doesNotMatch((await act('docReport', r, 'techFields')).download.text, /password/i)
  await db.collection('files').insertOne({ model: 'docReport', id: r._id, name: 'x.docx', at: new Date(Date.now() + 1e3).toISOString(), data: new Binary(sample('T', [{ key: 'customer.email', label: 'E' }], [])) }); await update('docReport', r._id, { companies: [] }, admin); assert.ok(text((await printWord(await get('docReport', r._id), 'quote', q)).data).includes((await get('org', q.customer.id)).email))
})

await ok('groups narrow records, rights and menus, and follow the groups they inherit', async () => {
  const u = await col('user').findOne({ role: 'Sales' }), base = await create('group', { name: 'Base', rights: ['Accept quotes directly'], menus: ['Sales & CRM'], rules: [{ name: 'mine', model: 'quote', field: 'salesAgent', op: 'is', value: '$me' }] }, admin)
  await create('group', { name: 'Team', users: [u._id], inherits: [base._id], access: [{ model: 'bill', read: false }, { model: 'org', read: true, write: true, create: true, delete: false }] }, admin); const me = await applyGroups({ ...u })
  assert.ok(me.rights.includes('Accept quotes directly')); assert.deepEqual(me.menus, ['Sales & CRM']); assert.ok(limited(me)); const { can } = await import('../shared/schema.js'); assert.ok(can(me, 'org')); assert.ok(!can(me, 'org', 'delete')); assert.ok(!can(me, 'bill', 'read')); assert.ok(!can({ ...me, access: { bill: { write: true } } }, 'bill'))
  const seen = await search('quote', { limit: 500 }, me); assert.ok(seen.total > 0); assert.ok(seen.rows.every(q => q.salesAgent?.name === u.name)); assert.equal((await search('bill', {}, me)).total, 0)
  const theirs = await col('quote').findOne({ 'salesAgent.id': { $ne: u._id } }); await assert.rejects(guardRecord(me, 'quote', theirs._id), /does not exist/); await guardRecord(me, 'quote', seen.rows[0]._id); await assert.rejects(guardRecord(me, 'bill', 1), /do not allow/); await guardRecord(admin, 'quote', theirs._id)
  assert.equal((await applyGroups({ ...admin })).rules, undefined); await assert.rejects(create('group', { name: 'Bad', rules: [{ model: 'quote', field: 'nope', op: 'is', value: 'x' }] }, admin), /field name/); assert.ok(buildQuery(model('quote'), {}, me))
})

await ok('extra rights: accept a quote directly, approve freight quotes only', async () => {
  const sales = { ...await col('user').findOne({ role: 'Sales' }), rights: [] }, q = async more => create('quote', { customer: org._id, quoteFor: 'Shipment', charges: [{ include: true, description: 'x', units: 1, sell: 100, buy: 50 }], ...more }, admin), a = await q()
  await assert.rejects(act('quote', a, 'directAccept', {}, sales), /extra right/); await act('quote', a, 'directAccept', {}, { ...sales, rights: ['Accept quotes directly'] }); assert.equal((await get('quote', a._id)).state, 'Accepted')
  for (const [quoteFor, works] of [['Shipment', true], ['Service Job', false]]) { const b = await q({ quoteFor }); await col('quote').updateOne({ _id: b._id }, { $set: { state: 'To Approve', approver: { id: admin._id, name: admin.name } } }); const p = act('quote', b, 'approve', {}, { ...sales, rights: ['Approve freight quotes'] }); works ? await p : await assert.rejects(p, /approver/) }
})

await ok('price lists, quantity steps and variants', async () => {
  const c = { _id: 1, sell: 100, buy: 60, category: { id: 9 } }, rules = [{ by: 'Discount %', value: 5 }, { by: 'Discount %', value: 10, category: { id: 9 }, minQty: 5 }, { by: 'Cost + Margin %', value: 40, charge: { id: 1 }, minQty: 10 }, { by: 'Fixed Price', value: 1, to: '2020-01-01' }]
  assert.deepEqual([1, 5, 10].map(q => priceOf(c, rules, q, today())), [95, 90, 100]); assert.equal(priceOf(c, [], 1, today(), true), null)
  const item = await create('chargeMaster', { name: 'Crew', code: 'CRW', sell: 200, buy: 100, basis: 'Shipment' }, admin), attr = await create('productAttribute', { name: 'Speed', values: [{ name: 'Slow' }, { name: 'Fast', extra: 50 }] }, admin); await update('chargeMaster', item._id, { attributes: [{ attribute: attr._id }] }, admin)
  await act('chargeMaster', item, 'makeVariants'); const vs = await col('chargeMaster').find({ 'variantOf.id': item._id }).sort({ sell: 1 }).toArray(); assert.deepEqual(vs.map(v => v.sell), [200, 250]); await assert.rejects(act('chargeMaster', item, 'makeVariants'), /exists already/)
  const l = await create('pricelist', { name: 'Fair', active: true, rules: [{ charge: item._id, by: 'Fixed Price', value: 150 }] }, admin); await update('org', org._id, { pricelist: l._id }, admin); const q = await create('quote', { customer: org._id, exRate: 1, charges: [{ include: true, charge: item._id, units: 1, sell: 200, buy: 100 }] }, admin); await act('quote', q, 'applyPrices'); assert.equal((await get('quote', q._id)).charges[0].sell, 150)
  assert.ok((await report('priceList', { from: today(), to: today() })).rows.length); await update('org', org._id, { pricelist: null }, admin)
})

await ok('a tax is split over accounts without losing a cent, and back on a credit note', async () => {
  const [a, b, c] = await col('account').find({ accType: 'Expense' }).limit(3).toArray(), split = ps => ps.map(([x, percent]) => ({ account: x._id, percent }))
  await assert.rejects(create('tax', { name: 'Bad', rate: 5, split: split([[a, 60]]) }, admin), /add up to 100/); const t = await create('tax', { name: 'Split', rate: 10, split: split([[a, 33.33], [b, 66.67]]), refundSplit: split([[c, 100]]) }, admin)
  const d = await invoice(99.99, { lines: [{ description: 'x', qty: 1, price: 99.99, exRate: 1, tax: t._id }] }), es = await entriesOf('proforma', d._id), of = x => es.filter(e => e.account.startsWith(x.code)).reduce((s, e) => s + e.credit - e.debit, 0); near(of(a) + of(b), d.taxTotal); assert.ok(of(a) > 0); near(es.reduce((s, e) => s + e.debit - e.credit, 0), 0)
  await act('proforma', d, 'createInvoice'); const r = await act('proforma', d, 'creditNote', { reason: 'Test' }), note = +r.open.split('/')[2]; await act('proforma', note, 'approveInvoice').catch(() => {}); assert.ok((await entriesOf('proforma', note)).some(e => e.account.startsWith(c.code) && e.debit > 0)); await balanced()
})

await ok('a card is reserved, then captured once or released', async () => {
  process.env.DUMMY_PAYMENT = '1'; await create('paymentAcquirer', { name: 'By hand', manual: true, active: true }, admin); const d = await invoice(80), pay = async x => payDummy(await get('proforma', x._id), { method: 'Card' })
  await pay(d); let now = await get('proforma', d._id); assert.equal(now.authorised, now.due); assert.ok(now.due > 0); await assert.rejects(pay(d), /not switched on/); await act('proforma', d, 'capturePayment'); now = await get('proforma', d._id); assert.equal(now.due, 0); assert.equal(now.authorised, null); await assert.rejects(act('proforma', d, 'capturePayment'))
  const e = await invoice(30); await pay(e); await act('proforma', e, 'voidPayment'); now = await get('proforma', e._id); assert.equal(now.authorised, null); assert.ok(now.due > 0); assert.equal((await act('proforma', e, 'paymentLink')).link.path, `/?invoice=${e._id}`); await balanced()
})

await ok('entries are reversed once, or go back to draft', async () => {
  const [a, b] = await col('account').find().limit(2).toArray(), e = await create('journalEntry', { name: 'X', date: today(), lines: [{ account: a._id, debit: 10 }, { account: b._id, credit: 10 }] }, admin); await act('journalEntry', e, 'postEntry')
  const r = await act('journalEntry', e, 'reverseEntry', { reason: 'Wrong' }), back = await get('journalEntry', +r.open.split('/')[2]); assert.equal(back.lines[0].credit, 10); await assert.rejects(act('journalEntry', e, 'reverseEntry'), /Already reversed/); await assert.rejects(act('journalEntry', e, 'resetEntry'), /reverses this entry/)
  await act('journalEntry', back, 'cancelEntry'); await act('journalEntry', e, 'resetEntry'); assert.equal((await get('journalEntry', e._id)).state, 'Draft'); await balanced()
})

await ok('settings are checked and change the rules', async () => {
  assert.equal(await col('setting').countDocuments({ code: { $in: SETTINGS.map(s => s[0]) } }), SETTINGS.length); await assert.rejects(setTo('creditCheck', 'Maybe'), /Yes or No/); await assert.rejects(setTo('sessionDays', 'x'), /number/)
  await setTo('quoteValidDays', '10'); const q = await create('quote', { customer: org._id, charges: [{ include: true, description: 'x', units: 1, sell: 100, buy: 95 }] }, admin); assert.equal(q.expiryDate, addDays(today(), 10)); await setTo('quoteMinMargin', '20'); await assert.rejects(act('quote', q, 'publish'), /margin/); await setTo('quoteMinMargin', '0')
  await setTo('billNeedsFile', 'No'); const v = await col('org').findOne({ partyTypes: 'Vendor' }), bill = () => create('bill', { vendor: v._id, reference: 'DUP-9', dueDate: today(), lines: [{ description: 'x', qty: 1, price: 5, exRate: 1 }] }, admin), one = await bill(); await act('bill', one, 'post'); await assert.rejects(act('bill', await bill(), 'post'), /already sent bill/)
  await setTo('closeNeedsFile', 'Yes'); await setTo('bookingNeedsQuote', 'Yes'); const h = await create('house', { customer: org._id, transportMode: 'SEA', shipmentType: 'EXP', cargoType: 'FCL' }, admin); await assert.rejects(act('house', h, 'changeStatus', { state: 'Booked' }), /no quote/)
  await setTo('creditNoteReason', 'Yes'); const i = await invoice(5); await act('proforma', i, 'createInvoice'); await assert.rejects(act('proforma', i, 'creditNote', {}), /reason/)
})

await ok('screen language and cost sheet', async () => {
  const u = await col('user').findOne({ role: 'Sales' }), l = await col('language').findOne({ isoCode: 'de' }); await act('language', l, 'activateLanguage'); const w = await languageOf({ ...u, language: { id: l._id } }); assert.equal(w.words.Save, 'Speichern'); assert.equal(w.rtl, false); assert.equal(await languageOf(u), null)
  const h = await col('house').findOne({ 'fin.estRev': { $gt: 0 } }); assert.match((await act('house', h, 'sendCostSheet', { to: 'boss@example.com' })).message, /simulated/)
})
await ok('Excel files: numbers, dates and text, and a saved report', async () => {
  const all = Buffer.from(toXlsx([['Name', 'When', 'Sum'], ['=1+1 <&>', '2026-03-01', 2.5], ['a\u0001b', null, 7]], 'A/B: report')).toString('utf8')
  assert.match(all, /name="A B  report"/); assert.match(all, /t="inlineStr"><is><t xml:space="preserve">=1\+1 &lt;&amp;&gt;</); assert.match(all, /<c r="B2" s="2"><v>46082<\/v>/); assert.match(all, /<c r="C2" s="3"><v>2.5</); assert.match(all, />ab</); assert.doesNotMatch(all, /<f>/)
  const d = await saveReport('customerDueReport', { from: today(), to: today() }, admin, 'Excel'), kept = await db.collection('files').findOne({ model: 'downloadReport', id: d._id }); assert.match(kept.name, /\.xlsx$/); assert.equal(Buffer.from(kept.data.buffer).toString('latin1', 0, 2), 'PK')
})

await ok('forgotten password: request, one-time link, weak password, sessions end', async () => {
  const u = await create('user', { name: 'Forgetful', email: 'forget@portlane.example.com', role: 'Sales', active: true, password: 'first-pass-1' }, admin), open = () => col('activity').countDocuments({ docModel: 'user', docId: u._id, state: 'Open' }), admins = await col('user').countDocuments({ role: 'Administrator', active: true })
  await askReset('nobody@portlane.example.com'); assert.equal(await open(), 0); await askReset(' Forget@portlane.example.com'); await askReset('forget@portlane.example.com'); assert.equal(await open(), admins)
  const first = (await act('user', u, 'resetLink')).link.path.split('/').at(-1), token = (await act('user', u, 'resetLink')).link.path.split('/').at(-1); assert.equal(await open(), 0); assert.equal(await db.collection('resets').countDocuments({ _id: token }), 0)
  await db.collection('sessions').insertOne({ _id: 'x', user: u._id, expires: new Date(Date.now() + 1e6) }); await assert.rejects(usePassword(first, 'second-pass-2'), /expired or was already used/); await assert.rejects(usePassword({ $ne: 1 }, 'second-pass-2'), /expired/); await assert.rejects(usePassword(token, 'short'), /at least 8/)
  await usePassword(token, 'second-pass-2'); assert.ok(verify('second-pass-2', (await get('user', u._id)).pass)); assert.equal(await db.collection('sessions').countDocuments({ user: u._id }), 0); await assert.rejects(usePassword(token, 'third-pass-3'), /already used/)
  const late = (await act('user', u, 'resetLink')).link.path.split('/').at(-1); await db.collection('resets').updateOne({ user: u._id }, { $set: { expires: new Date(1) } }); await assert.rejects(usePassword(late, 'third-pass-3'), /expired/); await update('user', u._id, { active: false }, admin); await assert.rejects(act('user', u, 'resetLink'), /Not available/)
})

await ok('container numbers on sea shipments, old and listed numbers stay', async () => {
  assert.equal(checkDigit('CSQU305438'), 3); const sea = { transportMode: 'SEA', shipmentType: 'EXP', cargoType: 'FCL' }, make = (number, more) => create('house', { ...sea, ...more, containers: [{ number, count: 1 }] }, admin)
  assert.equal((await make('csqu 305438-3')).containers[0].number, 'CSQU3054383'); await assert.rejects(make('CSQU3054384'), /last digit should be 3/); await assert.rejects(make('CSQA3054383'), /U, J or Z/); await make('Trailer 9', { transportMode: 'ROA', cargoType: 'FTL' })
  await create('containerNumber', { name: 'OWNBOX1' }, admin); const h = await make('OWNBOX1'); await update('house', h._id, { containers: [{ number: 'OWNBOX1', count: 1, sealNumber: 'S1' }] }, admin)
  await col('house').updateOne({ _id: h._id }, { $set: { 'containers.0.number': 'OLD1' } }); await update('house', h._id, { remarks: 'x', containers: [{ number: 'OLD1', count: 2 }] }, admin)
})

await ok('master shipment: fetch from houses, and its number on the houses', async () => {
  const sea = { transportMode: 'SEA', shipmentType: 'EXP', cargoType: 'FCL', autoWeight: true }, vessel = await col('vessel').findOne(), box = (weight, more) => ({ number: 'CSQU3054383', count: 1, weight, ...more })
  const a = await create('house', { ...sea, vessel: vessel._id, containers: [box(1000)], packages: [{ count: 3, weight: 400 }] }, admin), b = await create('house', { ...sea, containers: [box(2, { weightUnit: 't' }), { count: 1, weight: 50 }] }, admin), m = await create('master', { ...sea, containers: [box(1, { sealNumber: 'SEAL9' })] }, admin)
  await assert.rejects(act('master', m, 'fetchHouses'), /Attach house/); await assert.rejects(act('house', a, 'syncMbl'), /Attach this house/); await act('master', m, 'attachHouses', { ids: [a._id, b._id] }); await act('master', m, 'fetchHouses'); await act('master', m, 'fetchHouses')
  let d = await get('master', m._id); assert.equal(d.containers.length, 2); assert.deepEqual([d.containers[0].weight, d.containers[0].sealNumber, d.containers[0].house], [3000, 'SEAL9', null]); assert.equal(d.containers[1].house.id, b._id); assert.equal(d.packages[0].house.id, a._id); assert.equal(d.vessel.id, vessel._id); near(d.grossWeight, 3050)
  await assert.rejects(act('master', m, 'syncMbl'), /no MBL/); await update('master', m._id, { mbl: 'MBL-77' }, admin); await act('house', a, 'syncMbl'); assert.equal((await get('house', a._id)).mblRef, 'MBL-77'); assert.match((await act('master', m, 'syncMbl')).message, /on 1 house/); assert.match((await act('master', m, 'syncMbl')).message, /up to date/)
})

await ok('pictures: only real ones, not in lists or in the history', async () => {
  const pic = 'data:image/png;base64,iVBORw0KGgo=', c = await create('carrier', { name: 'Picture Line', logo: pic }, admin); assert.equal(c.logo, pic)
  for (const bad of ['data:image/svg+xml;base64,AAAA', 'javascript:alert(1)', 'data:image/png;base64,"><x', 'data:image/png;base64,' + 'A'.repeat(4e5)]) await assert.rejects(update('carrier', c._id, { logo: bad }, admin), /choose a PNG/)
  const row = (await search('carrier', { q: 'Picture Line' }, admin)).rows[0]; assert.equal(row.name, 'Picture Line'); assert.equal('logo' in row, false); await update('carrier', c._id, { logo: 'https://pictures.example/a.png' }, admin); assert.doesNotMatch(JSON.stringify(await db.collection('chatter').find({ model: 'carrier', id: c._id }).toArray()), /base64/)
})

await ok('quote charges summary by carrier and by mode', async () => {
  const [c1, c2] = await col('carrier').find().limit(2).toArray(), item = await col('chargeMaster').findOne(), line = (carrier, more) => ({ include: true, charge: item._id, basis: 'Shipment', units: 1, buy: 10, sell: 15, carrier, ...more })
  const q = await create('quote', { customer: org._id, multiCarrier: true, transportMode: 'SEA', charges: [line(c1._id), line(c1._id, { units: 2 }), line(c2._id), line(c2._id, { include: false })] }, admin), rows = async () => (await report('quoteChargesSummary', { quote: q._id })).rows
  let r = await rows(); assert.equal(r.length, 2); assert.deepEqual(r.map(x => x.by).sort(), [c1.name, c2.name].sort()); assert.deepEqual([r.find(x => x.by === c1.name).units, r.find(x => x.by === c1.name).profit], [3, 15])
  await update('quote', q._id, { multiCarrier: false, multimodalShipment: true, charges: [line(null, { legMode: 'AIR' }), line(null)] }, admin); r = await rows(); assert.equal(r.length, 2); assert.notEqual(r[0].by, r[1].by)
})

await ok('fetch invoice lines onto a draft bill', async () => {
  const i = await invoice(120), b = await create('bill', { vendor: org._id, date: today() }, admin); await assert.rejects(act('bill', b, 'fetchInvoice'), /Not available/); await update('bill', b._id, { invoice: i._id }, admin)
  await act('bill', b, 'fetchInvoice'); const d = await get('bill', b._id); near(d.untaxed, 120); assert.equal(d.currency.id, usd._id); await assert.rejects(act('bill', b, 'fetchInvoice'), /already has lines/)
})

await ok('e-invoice cancellation: request, call off, confirm, never on a paid invoice', async () => {
  const make = async () => { const d = await invoice(50); await update('proforma', d._id, { eStatus: 'Accepted (simulated)', eCode: 'x', invoiced: true, eCountry: 'IN' }, admin, { internal: true }); return d }, state = async d => { const x = await get('proforma', d._id); return [x.eStatus, x.booked] }
  const d = await make(); await assert.rejects(act('proforma', d, 'confirmECancel'), /Not available/); await assert.rejects(act('proforma', d, 'requestECancel'), /Give a reason/); await act('proforma', d, 'requestECancel', { reason: 'Wrong buyer' }); assert.deepEqual(await state(d), ['Cancellation Requested', true])
  await act('proforma', d, 'callOffECancel'); assert.deepEqual(await state(d), ['Accepted (simulated)', true]); await act('proforma', d, 'requestECancel', { reason: 'Wrong buyer' }); await act('proforma', d, 'confirmECancel'); assert.deepEqual(await state(d), ['Cancelled', false]); assert.equal((await get('proforma', d._id)).eCode, null)
  const p = await make(); await act('proforma', p, 'requestECancel', { reason: 'x' }); await act('proforma', p, 'payment', { amount: 10, date: today(), method: 'Cash' }); await assert.rejects(act('proforma', p, 'confirmECancel'), /has payments/); await balanced()
})

await ok('saved payment methods belong to one customer', async () => {
  for (const a of await col('paymentAcquirer').find({ manual: true }).toArray()) await update('paymentAcquirer', a._id, { manual: false }, admin); process.env.DUMMY_PAYMENT = '1'; assert.equal(await canSave(), true)
  const pay = async (x, b) => payDummy(await get('proforma', x._id), b, 'Person'), other = await col('org').findOne({ partyTypes: 'Customer', _id: { $ne: org._id } }), before = (await savedFor(org._id)).length; assert.equal(before, 0)
  await assert.rejects(pay(await invoice(20), { method: 'Card', save: true, decline: true }), /declined/); assert.equal((await savedFor(org._id)).length, 0)
  for (let i = 0; i < 2; i++) await pay(await invoice(20), { method: 'Card', save: true }); const [m, ...rest] = await savedFor(org._id); assert.equal(rest.length, 0)
  const again = await invoice(30); await pay(again, { saved: m._id }); assert.equal((await get('proforma', again._id)).due, 0); await assert.rejects(pay(await invoice(40, { customer: other._id }), { saved: m._id }), /was removed/)
})

await ok('grant portal access: administrator only, one account, one link', async () => {
  const o = await create('org', { name: 'Portal Test', partyTypes: ['Vendor'], email: 'Portal.Test@portlane.example.com' }, admin), sales = await col('user').findOne({ role: 'Sales' }); await assert.rejects(act('org', o, 'grantPortal', {}, sales), /Only an administrator/)
  const r = await act('org', o, 'grantPortal'); assert.match(r.link.path, /^\/#\/reset\//); const u = await col('user').findOne({ email: 'portal.test@portlane.example.com' }); assert.deepEqual([u.role, u.org.id], ['Vendor', o._id]); assert.equal((await get('org', o._id)).vendorPortal, true)
  await act('org', o, 'grantPortal'); assert.equal(await col('user').countDocuments({ 'org.id': o._id }), 1); await assert.rejects(act('org', org, 'grantPortal', { email: admin.email }), /already has this email/)
})

await ok('Excel files are read: text, dates, codes, sheets, damaged files', async () => {
  const wide = toXlsx([['A'], ['x']], 'Sheet1', 30.7); assert.match(Buffer.from(wide).toString('utf8'), /width="30\.7"[\s\S]*s="4" t="inlineStr"/); assert.deepEqual((await openXlsx(wide)).sheets, ['Sheet1'])
  const back = await openXlsx(toXlsx([['Name', 'Date', 'Amount'], ['=1+1 "a", b', '2026-03-31', 0.1 + 0.2], ['', '', -5]], 'My sheet')); assert.deepEqual(back.sheets, ['My sheet'])
  const rows = await back.rows('My sheet'); assert.deepEqual(rows, [['Name', 'Date', 'Amount'], ['=1+1 "a", b', '2026-03-31', '0.3'], ['', '', '-5']]); assert.deepEqual(parseCsv(plainCsv(rows)), rows)
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', rel = (id, type, to) => `<Relationship Id="${id}" Type="${R}/${type}" Target="${to}"/>`, rels = x => `<Relationships>${x}</Relationships>`
  const make = book => zip(new Map(Object.entries({ '_rels/.rels': rels(rel('a', 'officeDocument', '/xl/workbook.xml')), 'xl/workbook.xml': `<x:workbook>${book}<x:sheets><x:sheet name="Hidden" state="hidden" sheetId="1" r:id="r1"/><x:sheet name="A &amp; B" sheetId="2" r:id="r2"/></x:sheets></x:workbook>`,
    'xl/_rels/workbook.xml.rels': rels(rel('r1', 'worksheet', 'worksheets/one.xml') + rel('r2', 'worksheet', 'worksheets/two.xml') + rel('r3', 'styles', 'styles.xml') + rel('r4', 'sharedStrings', 'sharedStrings.xml')), 'xl/worksheets/one.xml': '<worksheet/>',
    'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="170" formatCode="00000"/><numFmt numFmtId="171" formatCode="[Red]&quot;day&quot; 0"/></numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="22"/><xf numFmtId="170"/><xf numFmtId="9"/><xf numFmtId="171"/></cellXfs></styleSheet>',
    'xl/sharedStrings.xml': '<sst><si><t>Zürich</t><rPh sb="0" eb="1"><t>no</t></rPh></si><si><r><t>two </t></r><r><rPr><b/></rPr><t>runs</t></r></si></sst>',
    'xl/worksheets/two.xml': '<x:worksheet><x:sheetData><x:row r="2"><x:c r="A2" t="s"><x:v>0</x:v></x:c><x:c r="C2" t="s"><x:v>1</x:v></x:c></x:row><x:row r="3"><x:c r="A3" s="1"><x:v>46112</x:v></x:c><x:c r="B3" s="2"><x:v>46112.75</x:v></x:c><x:c r="C3" s="3"><x:v>42</x:v></x:c><x:c r="D3" s="4"/><x:c r="E3" s="4"><x:v>0.05</x:v></x:c><x:c r="F3" s="5"><x:v>7</x:v></x:c><x:c r="G3" t="b"><x:v>1</x:v></x:c><x:c r="H3" t="str"><x:f>A1</x:f><x:v>calc</x:v></x:c></x:row><x:row r="4"><x:c r="A4" s="1"/></x:row></x:sheetData></x:worksheet>' }).map(([k, v]) => [k, Buffer.from(v)])))
  const b = await openXlsx(make('')); assert.deepEqual(b.sheets, ['A & B']); assert.deepEqual(await b.rows('A & B'), [Array(8).fill(''), ['Zürich', '', 'two runs', '', '', '', '', ''], ['2026-03-31', '2026-03-31T18:00', '00042', '', '5%', '7', 'Yes', 'calc']])
  assert.equal((await (await openXlsx(make('<x:workbookPr date1904="1"/>'))).rows('A & B'))[2][0], '2030-04-01')
  await assert.rejects(openXlsx(make('').subarray(0, 300)), /not an Excel file/); await assert.rejects(openXlsx(zip(new Map([['word/document.xml', Buffer.from('x')]]))), /not an Excel file/); await assert.rejects(openXlsx(Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0)), /old \.xls/)
})

await ok('a new account gets the next free number of its type', async () => {
  const add = (name, accType, more, user = admin) => create('account', { name, accType, ...more }, user), a = await add('Marketing', 'Expense'), b = await add('Travel', 'Expense'); assert.equal(+b.code, +a.code + 1); assert.match(a.code, /^60\d\d$/); assert.equal((await add('Own number', 'Expense', { code: 'X-1' })).code, 'X-1'); assert.ok(!(await add('No type')).code)
  const co = await col('company').findOne({}), who = { ...admin, company: { id: co._id, name: co.name } }; await create('accountSequence', { name: 'Own', code: 'E099', accType: 'Expense', company: { id: co._id } }, admin)
  assert.deepEqual([(await add('One', 'Expense', {}, who)).code, (await add('Two', 'Expense', {}, who)).code], ['E099', 'E100']); await create('accountSequence', { name: 'Worn', code: '1510', accType: 'Asset', company: { id: co._id } }, admin); assert.equal((await add('Safe', 'Asset', {}, who)).code, '1511') // 1510 is a fixed account
  await assert.rejects(create('accountSequence', { name: 'Bad', code: 'ABC', accType: 'Asset' }, admin), /first number/)
})

await ok('email template preview: fields, linked fields, defaults, unknown names, record rules', async () => {
  const t = await create('emailTemplate', { name: 'T', appliesTo: 'Quote', subject: 'Quote {{ref}} for {{customer.name}}', body: 'Dear {{ customer.contactPerson | customer }},\n{{nothing}} {{customer.nope}} {{ref|x}}' }, admin), c = await create('org', { name: 'Mail Test', partyTypes: ['Customer'] }, admin), q = await create('quote', { customer: { id: c._id } }, admin)
  const { preview: p } = await act('emailTemplate', t, 'previewTemplate', { record: { id: q._id } }); assert.equal(p.lines[0][1], `Quote ${q.ref} for Mail Test`); assert.equal(p.body, `Dear customer,\n{{nothing}} {{customer.nope}} ${q.ref}`); assert.deepEqual(p.bad, ['{{nothing}}', '{{customer.nope}}'])
  await assert.rejects(act('emailTemplate', t, 'previewTemplate', {}), /Choose the record/); await assert.rejects(act('emailTemplate', t, 'previewTemplate', { record: q._id }, { ...admin, role: 'Sales', access: { quote: { read: false } } }), /do not allow/)
  const u = await create('emailTemplate', { name: 'U', appliesTo: 'User accounts', body: '{{email}}' }, admin); await assert.rejects(act('emailTemplate', u, 'previewTemplate', { record: 1 }), /Applies to/)
})

await ok('analytic balance and shipment linked costs', async () => {
  const a = await create('analyticAccount', { name: 'Balance Test' }, admin), at = { id: a._id, name: a.name }, rent = await create('org', { name: 'Landlord', partyTypes: ['Vendor'] }, admin); await create('analyticItem', { name: 'Start', date: today(), account: at, amount: 500 }, admin)
  const cost = async p => (await report('chargeWiseCostAnalysis', { from: today(), to: today(), costBasis: 'Bill Date', costBy: 'Creditor', ...p })).rows.find(r => r.name === 'Landlord')?.cost
  const b = await create('bill', { vendor: { id: rent._id }, date: today(), dueDate: today(), lines: [{ description: 'Rent', qty: 2, price: 60, exRate: 1, analytic: at }] }, admin); assert.equal(await analyticBalance(a._id), 500); await act('bill', b, 'post'); near(await analyticBalance(a._id), 380)
  assert.equal(await cost({}), 120); assert.equal(await cost({ linkedOnly: 'Yes' }), undefined); await assert.rejects(cost({ linkedOnly: 'Maybe' }), /not an option/)
})

await ok('accounting setup: due dates from payment terms', async () => {
  const at = (options, days, dayOfTheMonth) => dueOn({ terms: [{ dueType: 'Percent', value: 30, days: 0 }, { dueType: 'Balance', options, days, dayOfTheMonth }] }, '2026-01-31')
  assert.deepEqual([at(null, 15), at('days after the end of the invoice month', 10), at('of the following month', 31), at('of the current month', 5), at('days after the invoice date', 1, 10), at('days after the invoice date', 5, 5)], ['2026-02-15', '2026-02-10', '2026-02-28', '2026-01-31', '2026-02-10', '2026-02-05'])
  const t = await create('paymentTerm', { name: 'Next month', terms: [{ dueType: 'Balance', days: 5, options: 'of the following month' }] }, admin), c = await create('org', { name: 'Term Test', partyTypes: ['Customer'], paymentTerms: { id: t._id } }, admin)
  assert.equal((await create('proforma', { customer: c._id, date: '2026-03-20', currency: usd._id, lines: [] }, admin)).dueDate, '2026-04-05'); const v = await create('org', { name: 'Vendor Term Test', partyTypes: ['Vendor'], vendorTerms: { id: t._id } }, admin); assert.equal((await create('bill', { vendor: v._id, date: '2026-03-20', lines: [] }, admin)).dueDate, '2026-04-05'); await assert.rejects(create('paymentTerm', { name: 'Open', terms: [{ dueType: 'Percent', value: 50 }] }, admin), /last line/)
})

await ok('accounting setup: fiscal positions, category accounts, analytic rules and tags', async () => {
  const [from, to] = await col('tax').find({ use: 'Sales', rate: { $gt: 0 } }).limit(2).toArray(), land = await create('country', { name: 'Testland' }, admin), group = await create('countryGroup', { name: 'Test region', countries: ['Testland'] }, admin)
  const [income, abroad] = await Promise.all(['Handling Income', 'Income Abroad'].map(name => create('account', { name, accType: 'Income' }, admin))), cat = await create('productCategory', { name: 'Setup test', income: { id: income._id } }, admin), item = await create('chargeMaster', { name: 'Setup item', category: { id: cat._id } }, admin)
  const mk = (name, more) => create('fiscalPosition', { name, auto: true, ...more }, admin); await mk('Region', { countryGroup: { id: group._id } }); await mk('Needs VAT', { country: { id: land._id }, vatRequired: true }); const near_ = await mk('Country', { country: { id: land._id }, taxMap: [{ from: { id: from._id }, to: { id: to._id } }], accountMap: [{ from: { id: income._id }, to: { id: abroad._id } }] })
  const [a, b] = await Promise.all(['Setup A', 'Setup B'].map(name => create('analyticAccount', { name }, admin))), tag = await create('analyticTag', { name: 'Split', distribution: true, shares: [{ account: { id: a._id }, share: 60 }, { account: { id: b._id }, share: 30 }] }, admin)
  const c = await create('org', { name: 'Fiscal Test', partyTypes: ['Customer'], country: { id: land._id } }, admin); await create('analyticRule', { name: 'Any', product: { id: item._id }, account: { id: b._id } }, admin); await create('analyticRule', { name: 'Closer', product: { id: item._id }, partner: { id: c._id }, account: { id: a._id }, tags: [{ id: tag._id }] }, admin); await create('analyticRule', { name: 'Over', product: { id: item._id }, partner: { id: c._id }, account: { id: b._id }, to: '2020-01-01' }, admin)
  const make = customer => create('proforma', { customer, date: today(), currency: usd._id, lines: [{ charge: { id: item._id }, qty: 1, price: 100, exRate: 1, tax: { id: from._id } }] }, admin), d = await make(c._id), other = await make(org._id)
  assert.equal(d.fiscalPosition.id, near_._id); assert.equal(d.lines[0].tax.id, to._id); assert.equal(d.lines[0].analytic.id, a._id); assert.equal(other.lines[0].tax.id, from._id); assert.equal(other.lines[0].analytic.id, b._id)
  await act('proforma', d, 'approveInvoice'); await act('proforma', other, 'approveInvoice'); const booked = async x => (await entriesOf('proforma', x._id)).filter(e => /Income/.test(e.account)).map(e => [e.account.split(' ').slice(1).join(' '), e.credit])
  assert.deepEqual(await booked(d), [['Income Abroad', 60], ['Income Abroad', 30], ['Income Abroad', 10]]); assert.deepEqual(await booked(other), [['Handling Income', 100]]); assert.equal(await analyticBalance(a._id), 60); assert.equal(await analyticBalance(b._id), 130)
})

await ok('accounting setup: finance reports, bank journals, allowed accounts, currencies', async () => {
  const p = { from: '2000-01-01', to: today() }, by = r => Object.fromEntries(r.rows.filter(x => x.head).map(x => [x.label, x.balance])), id = async name => (await col('financeReport').findOne({ name }))._id, mine = async (name, more) => report('financeReport', { ...p, financeReport: await id(name), ...more })
  const [pl, bs, std, sheet] = [await mine('Profit & Loss'), await mine('Balance Sheet'), await report('profitLoss', p), await report('balanceSheet', p)].map(by); near(pl['Net Profit'], std['Net Profit']); near(bs.Assets, sheet.Assets); near(bs.Assets, bs.Liabilities + bs.Equity)
  const r = await mine('Profit & Loss'), kids = r.rows.slice(1, r.rows.findIndex((x, i) => i && x.head)); near(kids.reduce((s, x) => s + x.balance, 0), pl.Income); const sales = await col('journal').findOne({ type: 'Sales' }), only = by(await mine('Profit & Loss', { journal: sales._id })); assert.equal(only['Cost of Revenue'], 0); assert.ok(only.Income > 0)
  const bad = (sections, why) => assert.rejects(create('financeReport', { name: 'Bad', sections }, admin), why); await bad([{ name: 'A', code: 'A', formula: 'B' }, { name: 'B', code: 'B', formula: 'A' }], /back to itself/); await bad([{ name: 'A', code: 'A', formula: 'X + 1;' }], /a formula is/); await bad([{ name: 'A', code: 'A', formula: 'NOPE' }], /no section/); await bad([{ name: 'A', code: 'A' }, { name: 'B', code: 'A' }], /used twice/)
  const acc = await create('bankAccount', { name: 'Second Bank', accountNumber: 'TEST-1', makeJournal: true }, admin), j = await col('journal').findOne({ 'bankAccount.id': acc._id }), led = await col('account').findOne({ _id: j.account.id }); assert.equal(j.type, 'Bank'); assert.equal(led.accType, 'Bank'); assert.ok(led.code)
  await update('bankAccount', acc._id, { holderName: 'Us' }, admin); assert.equal(await col('journal').countDocuments({ 'bankAccount.id': acc._id }), 1)
  const strict = await create('journal', { name: 'Strict', type: 'Miscellaneous', allowedTypes: ['Expense'] }, admin), e6 = await col('account').findOne({ code: '6000' }), entry = x => create('journalEntry', { name: 'E', date: today(), journal: { id: strict._id }, lines: [{ account: { id: x._id }, debit: 5 }, { account: { id: e6._id }, credit: 5 }] }, admin); await entry(e6); await assert.rejects(entry(led), /not allowed/)
  const c = await create('currency', { code: 'CHF', name: 'CHF', rates: [{ date: '2026-01-02', rate: 0.8 }, { date: '2026-02-02', rate: 0.9 }] }, admin); assert.deepEqual([c.fullName, c.updated, c.rates[0].perUnit, c.autoRate], ['Swiss Franc', '2026-02-02', 1.25, true])
})

await ok('organizations: addresses, next activity, who was invoiced or billed', async () => {
  const c = await create('org', { name: 'Address Test', partyTypes: ['Customer', 'Shipper'], address: 'Main 1', addresses: [{ type: 'Invoice Address', address: 'Old 2' }, { type: 'Invoice Address', address: 'Bill 3', city: 'Pune', zip: '411001', isDefault: true }, { type: 'Delivery Address', address: 'Drop 4' }] }, admin)
  assert.deepEqual([addressFor(c, 'Invoice Address'), addressFor(c, 'Delivery Address'), addressFor(c, 'Private Address')], ['Bill 3, Pune 411001', 'Drop 4', null]); await assert.rejects(update('org', c._id, { addresses: [{ type: 'Moon' }] }, admin), /not an option/)
  const has = async f => (await search('org', { q: 'Address Test', named: [f] }, admin)).total; assert.deepEqual([await has('Customer Invoices'), await has('Vendor Bills')], [0, 0]); await create('proforma', { customer: c._id, currency: usd._id, lines: [] }, admin); assert.deepEqual([await has('Customer Invoices'), await has('Vendor Bills')], [1, 0])
  for (const [name, dueDate, state] of [['Later', '2099-02-01', 'Open'], ['First', '2099-01-01', 'Open'], ['Gone', '2098-01-01', 'Done']]) await create('activity', { name, dueDate, docModel: 'org', docId: c._id, state }, admin, { internal: true })
  assert.equal((await search('org', { q: 'Address Test' }, admin)).rows[0].nextActivity, '2099-01-01 First'); const g = (await search('org', { q: 'Address Test', groupBy: 'partyTypes' }, admin)).groups; assert.deepEqual(g.map(x => x.value).sort(), ['Customer', 'Shipper']); assert.ok(g[0].rows[0].nextActivity)
})

await ok('schedules: names, times, details of the carrier, source of the data', async () => {
  const [a, b] = await col('port').find({ isSea: true, 'country.id': { $exists: true } }).limit(2).toArray(), code = async p => (await col('country').findOne({ _id: p.country.id })).code, sea = await col('carrier').findOne({ scac: { $nin: [null, ''] } })
  const s = await create('sailing', { voyageNumber: '77E', carrier: sea._id, originPort: a._id, destinationPort: b._id, etd: '2099-03-01T08:30', eta: '2099-03-11' }, admin); assert.deepEqual([s.name, s.scac, s.etd, s.eta, s.transitDays], [`[77E] ${sea.scac} (${await code(a)} → ${await code(b)})`, sea.scac, '2099-03-01T08:30', '2099-03-11T00:00', 10])
  const blank = await create('air', {}, admin); assert.deepEqual([blank.name, blank.source], ['New Schedule', 'Manual Entry']); await assert.rejects(update('sailing', s._id, { eta: '2099-02-01' }, admin), /before ETD/)
  await importRows('air', [{ flightNumber: 'ZZ9', etd: '2099-01-01 09:15' }], admin); const f = await col('air').findOne({ flightNumber: 'ZZ9' }); assert.deepEqual([f.source, f.name, f.etd], ['Imported', '[ZZ9]', '2099-01-01T09:15'])
  const h = await create('house', { customer: org._id, transportMode: 'SEA', originPort: a._id, destinationPort: b._id, etd: '2099-02-01' }, admin); await act('house', h, 'fetchLegs'); const got = await get('house', h._id); assert.deepEqual([got.etd, got.eta], ['2099-03-01', '2099-03-11'])
})
await ok('allowed companies: only those records, also through charges, and no reports', async () => {
  const [a, b] = await col('company').find().sort({ _id: 1 }).limit(2).toArray(), base = { name: 'Two', email: 'two@portlane.example.com', role: 'Operations', active: true }
  await assert.rejects(create('user', { ...base, companies: [a._id], company: b._id }, admin), /one of the allowed/)
  const u = await create('user', { ...base, companies: [a._id] }, { ...admin, company: { id: b._id, name: b.name } }); assert.equal(u.company.id, a._id)
  const ours = await create('house', { transportMode: 'SEA', company: a._id }, admin), theirs = await create('house', { transportMode: 'SEA', company: b._id }, admin)
  const me = await applyGroups({ ...u }), charge = async h => { const c = await col('charge').findOne({ 'house.id': { $exists: true } }); return (await col('charge').insertOne({ ...c, _id: 9e6 + h._id, house: { id: h._id, name: h.ref } })).insertedId }
  assert.ok(limited(me)); await guardRecord(me, 'house', ours._id); await assert.rejects(guardRecord(me, 'house', theirs._id), /does not exist/)
  const [c1, c2] = [await charge(ours), await charge(theirs)]; await guardRecord(me, 'charge', c1); await assert.rejects(guardRecord(me, 'charge', c2), /does not exist/)
  assert.ok((await search('house', { limit: 5000 }, me)).rows.every(h => !h.company || h.company.id === a._id)); assert.deepEqual((await search('company', {}, me)).rows.map(c => c._id), [a._id])
  await assert.rejects(create('house', { transportMode: 'SEA', company: b._id }, me), /do not work for/); await assert.rejects(update('house', ours._id, { company: b._id }, me), /do not work for/)
  await col('charge').deleteMany({ _id: { $in: [c1, c2] } }); assert.equal((await applyGroups({ ...u, companies: [] })).only, undefined); assert.equal((await applyGroups({ ...admin, companies: [{ id: a._id }] })).only, undefined)
})
await ok('approver of a user, tariff file with charges, counted columns, labels', async () => {
  const [x, boss] = await col('user').find({ role: 'Sales' }).toArray().then(async l => [l[0], await col('user').findOne({ role: 'Administrator' })])
  await update('user', boss._id, { approvalAuthority: false }, admin); await assert.rejects(update('user', x._id, { approver: boss._id }, admin), /not marked as an approval/)
  await update('user', boss._id, { approvalAuthority: true }, admin); const u = await update('user', x._id, { approver: boss._id }, admin)
  const org = await col('org').findOne({ partyTypes: 'Customer' }), cm = await col('chargeMaster').find().limit(2).toArray(), q = await create('quote', { customer: org._id, exRate: 1, charges: [{ include: true, charge: cm[0]._id, units: 1, sell: 2, buy: 1 }] }, admin)
  await runAction('quote', q._id, 'sendForApproval', {}, u); assert.equal((await get('quote', q._id)).approver.id, boss._id)
  const row = (name, c, rate) => ({ name, transportMode: 'SEA', 'charges.charge': c, 'charges.rate': rate }), r = await importRows('sellTariff', [row('T1', cm[0].name, '10'), row('', cm[1].name, '20'), row('T2', cm[0].name, '30'), row('T3', cm[0].name, '1'), row('T3', 'No such charge', '1')], admin)
  assert.equal(r.created, 2); assert.deepEqual(r.errors.map(e => e.slice(0, 5)), ['Row 4', 'Row 5']); const t = await col('sellTariff').findOne({ name: 'T1' }); assert.deepEqual([t.charges.map(c => c.rate), t.activeCharges], [[10, 20], 2])
  const p = await create('hsCode', { name: 'Parent', code: 'P1' }, admin); await create('hsCode', { name: 'Child', code: 'P1.1', parent: p._id }, admin); assert.equal((await search('hsCode', { q: 'P1', named: ['Main Category'] }, admin)).rows.find(h => h._id === p._id).counted, 1)
  assert.equal(model('location').fields.code.label, 'LOC Code'); assert.ok(model('language').filters.some(f => f[0] === 'Archived'))
})

await ok('ETL templates decide the columns and what happens to records that exist', async () => {
  const t = await create('etlTemplate', { name: 'Goods template', model: 'org', sheetName: 'Partners', operation: 'Force Update', recordKey: 'Email', fields: [{ source: 'Mail', field: 'Email', needed: true }, { source: 'Partner', field: 'name' }, { source: 'Tel', field: 'phone', defaultValue: '100' }] }, admin)
  await assert.rejects(create('mapping', { name: 'Wrong', model: 'port', template: t._id }, admin), /is for Organizations/)
  const m = await create('mapping', { name: 'By template', model: 'org', template: t._id }, admin); assert.equal(m.sheetName, 'Partners'); await assert.rejects(act('mapping', m, 'scan', { csv: 'Partner\nX' }), /no column Mail/)
  const old = await create('org', { name: 'Tpl Old', email: 'tpl@old.example' }, admin), go = async csv => { await act('mapping', m, 'scan', { csv }); const r = await act('mapping', m, 'runImport'); return get('etlRun', +r.open.split('/')[2]) }
  let run = await go('Mail,Partner\ntpl@old.example,Tpl Renamed\ntpl@new.example,Tpl New'); assert.deepEqual([run.created, run.updated, run.skipped, run.failed], [1, 1, 0, 0]); const now = await get('org', old._id); assert.deepEqual([now.name, now.phone], ['Tpl Renamed', '100'])
  await create('org', { name: 'Tpl Twin', email: 'tpl@new.example' }, admin); run = await go('Mail,Partner\ntpl@new.example,Which'); assert.deepEqual([run.updated, run.failed], [0, 1]); assert.match(run.errors, /More than one record/)
  await update('etlTemplate', t._id, { operation: 'Skip Row' }, admin); run = await go('Mail,Partner\ntpl@old.example,No\ntpl@third.example,Tpl Third'); assert.deepEqual([run.created, run.updated, run.skipped], [1, 0, 1]); assert.equal((await get('org', old._id)).name, 'Tpl Renamed')
  await update('etlTemplate', t._id, { operation: 'Create New' }, admin); await update('mapping', m._id, { skipKnown: true }, admin); run = await go('Mail,Partner\ntpl@old.example,No'); assert.deepEqual([run.created, run.skipped], [0, 1])
  assert.match((await act('etlTemplate', t, 'downloadTemplate')).download.text, /^\uFEFF?Mail,Partner,Tel/); await act('etlTemplate', t, 'fillFields'); await assert.rejects(act('etlTemplate', t, 'fillFields'), /already/)
})

await ok('ETL reports: summary, detail and unfolding lines add up to the same totals', async () => {
  const from = '2020-01-01', to = '2099-12-31'
  for (const k of ['customerWiseBillingReport', 'salespersonWiseTeusAndProfitabilityReport', 'tradelineWiseCarrierTeusInvoiceReport', 'pendingCarrierInvoiceReport', 'accountingWithoutShipment', 'agedPayable', 'agedReceivable']) {
    const [a, s, d] = await Promise.all([undefined, 'Summary', 'Detail'].map(reportType => report(k, { from, to: k.startsWith('aged') ? today() : to, reportType }))); assert.deepEqual(s.totals, a.totals, k); assert.deepEqual(d.totals, a.totals, k)
    assert.ok(s.rows.every(r => !r.level && !r.head)); assert.ok(d.rows.every(r => !r.shut)); assert.equal(d.rows.length, a.rows.length)
    for (const c of ['count', 'total', 'amount', 'estRev'].filter(c => a.totals?.[c] !== undefined && !k.startsWith('aged'))) near(a.rows.filter(r => r.level === 1).reduce((x, r) => x + (r[c] || 0), 0), a.totals[c], k)
  }
  const houses = await col('house').countDocuments({ date: { $gte: from }, state: { $ne: 'Cancelled' } }), docs = await report('shipmentDocumentAnalysis', { from, to }); assert.equal(docs.totals.count, houses); assert.equal(docs.rows.filter(r => r.level === 2).length, houses); assert.ok(docs.totals.bls <= houses)
  for (const houseBy of ['Transport Mode', 'ETD', 'Created On', 'Status']) assert.equal((await report('consolidatedHouseShipmentReport', { from, to, houseBy })).totals.count, await col('house').countDocuments({ date: { $gte: from } }), houseBy)
  const one = await report('shipmentAnalysis', { from, to }), two = await report('shipmentAnalysis', { from, to, thenBy: 'Freight product' }); assert.deepEqual(two.totals, one.totals); assert.ok(two.rows.length > one.rows.length); near(one.totals.recMargin, one.totals.recRev - one.totals.recCost)
  assert.ok(one.saved)
})

await ok('top bar: chats stay private, channels are open, several companies, preferences', async () => {
  const staff = await col('user').find({ active: true, role: { $nin: ['Customer', 'Vendor'] } }).limit(3).toArray(), [a, b, c] = staff, guest = await col('user').findOne({ role: 'Customer' })
  const { id } = await startTalk({ user: b._id }, a); assert.equal((await startTalk({ user: a._id }, b)).id, id); assert.equal((await talksOf(b)).find(t => t.id === id).name, a.name)
  await sayIn(id, ' Hello ', a); await sayIn(id, 'Second', a); assert.equal((await talksOf(a)).find(t => t.id === id).unread, 0); assert.equal((await talksOf(b)).find(t => t.id === id).unread, 2)
  assert.deepEqual((await readTalk(id, b)).map(l => [l.text, l.own]), [['Hello', false], ['Second', false]]); assert.equal((await talksOf(b)).find(t => t.id === id).unread, 0)
  assert.ok(!(await talksOf(c)).some(t => t.id === id)); await assert.rejects(readTalk(id, c), /not found/); await assert.rejects(sayIn(id, 'x', c), /not found/); await assert.rejects(sayIn(id, '  ', a), /Write/)
  await assert.rejects(startTalk({ user: guest._id }, a), /colleague/); await assert.rejects(startTalk({ user: a._id }, a), /colleague/); await assert.rejects(startTalk({ user: { $gt: 0 } }, a), /colleague/); await assert.rejects(startTalk({ channel: ' # ' }, a), /name/)
  const ch = await startTalk({ channel: ' Customs & Duty ' }, a); assert.equal(ch.id, 'c-customs-duty'); await sayIn(ch.id, 'Hi all', a); assert.equal((await readTalk(ch.id, c)).length, 1); assert.ok((await talksOf(c)).some(t => t.id === 'c-general'))
  await assert.rejects(update('user', a._id, { timezone: 'Mars/Base' }, a, { internal: true }), /time zone/)

  const [x, y] = await col('company').find({}).sort({ _id: 1 }).limit(2).toArray(), count = company => col('house').countDocuments(buildQuery(MODELS.house, { company })), none = await col('house').countDocuments({ company: null, archived: { $ne: true } })
  assert.deepEqual([few(''), few([]), few('3,x,1'), few(2)], [null, null, [3, 1], [2]]); assert.equal(await count([]), await count()); assert.equal(await count([x._id, y._id]), await count(x._id) + await count([y._id]) - none)
  await create('interBranch', { name: 'Desk hire', from: x._id, to: y._id, amount: 70, date: today() }, null, { internal: true }).then(d => update('interBranch', d._id, { state: 'Confirmed' }, null, { internal: true }))
  const branch = async co => (await journal(today(), co)).filter(e => e.k === 'interBranch' && e.label === 'Desk hire'); assert.equal((await branch(x._id)).length, 2); assert.equal((await branch([y._id])).length, 2); assert.equal((await branch([x._id, y._id])).length, 0)
  assert.deepEqual((await report('trialBalance', { company: `${x._id},${y._id}` })).company, [x._id, y._id])

  const act = await create('activity', { name: 'Call the agent', assignedTo: a._id, dueDate: addDays(today(), -1) }, a), list = f => col('activity').countDocuments(buildQuery(MODELS.activity, { named: ['My Activities', f] }, a)); assert.ok(act)
  assert.ok(await list('Overdue') >= 1); assert.equal(await list('Overdue') + await list('Due Today') + await list('Upcoming'), await list('Open'))
})

await ok('payment terms in parts, notes in the invoice series, journal groups, tax closing, tariffs in another currency', async () => {
  const mk = (k, b) => create(k, b, admin, { internal: true }), [cust, vend] = await Promise.all(['Customer', 'Vendor'].map(t => col('org').findOne({ partyTypes: t }))), company = await mk('company', { name: 'Closing Co', code: 'CLO' }), co = { id: company._id }, d0 = today().slice(0, 8) + '01'
  const term = await mk('paymentTerm', { name: 'Parts', terms: [{ dueType: 'Percent', value: 30, days: 0, options: 'days after the invoice date' }, { dueType: 'Fixed Amount', value: 100, days: 10, options: 'days after the invoice date' }, { dueType: 'Balance', days: 60, options: 'days after the invoice date' }] })
  await assert.rejects(create('paymentTerm', { name: 'Bad', terms: [{ dueType: 'Percent', value: 80 }, { dueType: 'Percent', value: 30 }, { dueType: 'Balance' }] }, admin), /100/)
  const tax = await mk('tax', { name: 'Closing 10', rate: 10, use: 'Sales', baseGrid: '1', taxGrid: '2' }), p = await mk('proforma', { customer: { id: cust._id }, company: co, date: d0, paymentTerm: { id: term._id }, lines: [{ description: 'A', qty: 1, price: 1000, tax: { id: tax._id } }] })
  const parts = async () => (await get('proforma', p._id)).installments.map(x => [x.dueDate, x.amount, x.due]); assert.equal(p.dueDate, addDays(d0, 60)); assert.deepEqual(await parts(), [[d0, 330, 330], [addDays(d0, 10), 100, 100], [addDays(d0, 60), 670, 670]])
  await update('proforma', p._id, { dueDate: addDays(d0, 5) }, admin); assert.deepEqual((await parts()).map(x => x[0]), [d0, addDays(d0, 5), addDays(d0, 5)]); await update('proforma', p._id, { dueDate: addDays(d0, 60) }, admin)
  await act('proforma', p, 'approveInvoice'); await act('proforma', p, 'createInvoice'); await act('proforma', p, 'payment', { amount: 380, date: d0 }); assert.deepEqual((await parts()).map(x => x[2]), [0, 50, 670])
  const far = addDays(d0, 40), aged = await report('agedReceivable', { from: d0, to: far, company: company._id }), row = aged.rows.filter(r => r.level === 1 && !r.sub); near(aged.totals.total, 720); assert.deepEqual(row.map(r => r.total), [50, 670]); near(aged.totals.b0, 670); near(aged.totals.b1, 50)
  assert.ok((await search('proforma', { named: ['Overdue Invoices'], domain: { 'company.id': company._id } }, admin)).total === (addDays(d0, 10) < today() ? 1 : 0))

  const grids = Object.fromEntries((await report('taxReport', { from: d0, to: far, company: company._id, taxBy: 'Tax Grid' })).rows.map(r => [r.label, r.balance])); assert.deepEqual(grids, { 1: 1000, 2: 100 })
  const b = await mk('bill', { vendor: { id: vend._id }, company: co, date: d0, lines: [{ description: 'B', qty: 1, price: 300, tax: { id: tax._id } }] }); await act('bill', b, 'post')
  const span = { from: d0, to: addDays(d0, 27), company: company._id }, r = await closeTaxes(span, admin), entry = await get('journalEntry', +r.open.split('/')[2]); assert.equal(entry.state, 'Draft')
  assert.deepEqual(entry.lines.map(l => [l.account.name.slice(0, 40), l.debit, l.credit]).map(l => l.slice(1)).sort((x, y) => y[0] - x[0]), [[100, 0], [0, 30], [0, 70]].sort((x, y) => y[0] - x[0])); await act('journalEntry', entry, 'postEntry')
  const left = (await journal('9999', company._id)); for (const code of ['1200', '2100']) near(left.filter(e => e.code === code).reduce((s, e) => s + e.debit - e.credit, 0), 0); near(left.filter(e => e.code === '2110').reduce((s, e) => s + e.credit - e.debit, 0), 70)
  await assert.rejects(closeTaxes(span, admin), /already closes/); await act('journalEntry', entry, 'reverseEntry', {}); assert.ok(await closeTaxes(span, admin)); await assert.rejects(closeTaxes({ from: d0, to: far }, admin), /one company/)

  const sales = await mk('journal', { name: 'Closing sales', code: 'CLS', type: 'Sales', company: co, active: true, creditSequence: true }), note = async () => get('proforma', +(await act('proforma', p, 'creditNote', { amount: 11, reason: 'x' })).open.split('/')[2])
  assert.match((await note()).ref, /^RINV/); await update('journal', sales._id, { creditSequence: false }, admin); const n1 = await note(); assert.match(n1.ref, /^INV\/\d{4}\/\d{5}$/); const q = await mk('proforma', { customer: { id: cust._id }, company: co, lines: [{ description: 'C', qty: 1, price: 5 }] })
  await act('proforma', q, 'approveInvoice'); await act('proforma', q, 'createInvoice'); assert.equal(+(await get('proforma', q._id)).invoiceNo.slice(-5), +n1.ref.slice(-5) + 1)

  const g = await mk('journalGroup', { name: 'No sales', excluded: [{ id: sales._id }] }), tb = await report('trialBalance', { from: d0, to: far, company: company._id, journalGroup: g._id }); near(tb.totals.debit, tb.totals.credit); assert.ok(!tb.rows.some(x => x.code === '4000')); assert.ok(tb.rows.some(x => x.code === '5000'))
  const one = await report('invoiceVendorBillReport', { from: far, to: far, billNo: b._id }); assert.deepEqual(one.rows.map(x => x.ref), [b.ref])

  const same = { charge: null, qty: 1, price: 4 }, s = await mk('proforma', { customer: { id: cust._id }, lines: [{ ...same, similar: true }, same, { ...same, similar: true }] }); await act('proforma', s, 'groupCharges'); assert.deepEqual((await get('proforma', s._id)).lines.map(l => l.qty), [2, 1])

  const eur = await mk('currency', { name: 'TSA', rate: 2, active: true }), usd = await mk('currency', { name: 'TSB', rate: 1, active: true }), charge = await mk('chargeMaster', { name: 'Tariff test', warnText: 'Ask first' }); await mk('sellTariff', { name: 'Two moneys', transportMode: 'RAIL', currency: { id: usd._id }, charges: [{ charge: { id: charge._id }, basis: 'Shipment', rate: 10, currency: { id: eur._id }, active: true }] })
  const quote = await mk('quote', { customer: { id: cust._id }, transportMode: 'RAIL', currency: { id: usd._id }, exRate: 1 }); await act('quote', quote, 'fetchSell'); assert.equal((await get('quote', quote._id)).charges.find(c => c.charge.id === charge._id).sell, 5)
  assert.ok((await search('chargeMaster', { named: ['Warnings'] }, admin)).rows.some(c => c._id === charge._id))
  const map = await mk('mapping', { name: 'By hand', model: 'org' }); await act('mapping', map, 'scan', { csv: 'Name\nHand Made Org' }); const run = await create('etlRun', { mapping: { id: map._id } }, admin); await act('etlRun', run, 'executeRun'); const done = await get('etlRun', run._id); assert.equal(done.created, 1); assert.ok(done.ranOn); assert.equal(await col('etlRun').countDocuments({ 'mapping.id': map._id }), 1)
  await assert.rejects(act('etlRun', done, 'executeRun'), /Not available/); await act('etlRun', done, 'revokeRun'); assert.equal(await col('org').countDocuments({ name: 'Hand Made Org' }), 0)
})

await ok('upgrade: carrier agents of older data become organizations, once', async () => {
  const carrier = await col('carrier').findOne(), h = await col('house').findOne(), own = { id: 900001, name: 'Old Agency' }, orgs = () => col('org').countDocuments({ name: 'Old Agency' }), again = () => db.collection('meta').deleteOne({ _id: 'topup-10' }).then(topUp)
  await col('carrierAgent').insertOne({ _id: own.id, name: own.name, email: 'old@agency.example', carrier: { id: carrier._id, name: carrier.name } }); await col('house').updateOne({ _id: h._id }, { $set: { carrierAgent: own } }); const sales = await create('journal', { name: 'Kept', code: 'KPT', type: 'Sales', creditSequence: false }, admin, { internal: true })
  await again(); const o = await col('org').findOne({ name: 'Old Agency' }); assert.deepEqual(o.partyTypes, ['Carrier Agent']); assert.equal(o.freightCarrier.id, carrier._id); assert.equal((await get('house', h._id)).carrierAgent.id, o._id)
  await again(); assert.equal(await orgs(), 1); assert.equal((await get('journal', sales._id)).creditSequence, false); assert.equal(await col('account').countDocuments({ code: '2110' }), 1); assert.equal(await col('carrierAgent').countDocuments(), 1)
})

console.log(`${n} of ${all} checks passed`); await close(); process.exit()
