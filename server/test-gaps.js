// Checks of assets, cheques, lock dates, taxes, transfers, master lists and shared charges: node server/test-gaps.js
import assert from 'node:assert/strict'
import { DIVISOR, LISTS, choices } from '../shared/schema.js'
import { close, col, connect, db } from './db.js'
import { addDays, addMonths, create, get, link, spread, taxOf, today, update } from './core.js'
import { runAction } from './actions.js'
import { journal, report } from './reports.js'
import { inWords } from '../shared/words.js'
import { canWrite } from '../shared/schema.js'
import { autoPost, readRates } from './extras.js'
import { importRows } from './actions.js'
import { indexes, seed } from './seed.js'
import { topUp } from './topup.js'

let n = 0
const ok = async (name, fn) => { try { await fn(); n++; console.log('ok  ', name) } catch (e) { process.exitCode = 1; console.log('FAIL', name, '\n    ', e.stack.split('\n').slice(0, 5).join('\n     ')) } }
const near = (a, b, m) => assert.ok(Math.abs(a - b) < 0.02, `${m || ''} ${a} vs ${b}`), idOf = r => +r.open.split('/')[2]

await ok('depreciation lines and taxes', () => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28'); assert.equal(addMonths('2026-02-28', 1), '2026-03-31'); assert.equal(addMonths('2026-01-15', -2), '2025-11-15')
  const base = { value: 1000, salvage: 100, method: 'Straight Line', count: 3, interval: '12', first: '2026-12-31' }, sum = ls => ls.reduce((s, l) => s + l.amount, 0)
  assert.deepEqual(spread(base).map(l => [l.date, l.amount, l.left]), [['2026-12-31', 300, 600], ['2027-12-31', 300, 300], ['2028-12-31', 300, 0]])
  const pro = spread({ ...base, prorata: true, prorataDate: '2026-07-01' }); assert.equal(pro.length, 4); near(pro[0].amount, 300 * 183 / 365); near(sum(pro), 900)
  assert.deepEqual(spread({ ...base, salvage: 0, method: 'Declining', factor: 0.4 }).map(l => l.amount), [400, 240, 360]); near(sum(spread({ ...base, value: 100, salvage: 0, count: 7, interval: '1' })), 100)
  assert.deepEqual(taxOf({ rate: 5 }, 200, 1), { net: 200, tax: 10 }); assert.deepEqual(taxOf({ rate: 5, included: true }, 210, 1), { net: 200, tax: 10 }); assert.deepEqual(taxOf({ rate: 3, method: 'Fixed' }, 200, 4), { net: 200, tax: 12 }); assert.deepEqual(taxOf({ rate: 18, reverse: true }, 200, 1), { net: 200, tax: 0 })
  assert.deepEqual(taxOf({ method: 'Group', children: [{ id: 1 }, { id: 2 }] }, 100, 1, new Map([[1, { rate: 10, affectBase: true }], [2, { rate: 10 }]])), { net: 100, tax: 21 })
})

await connect({ memory: true, name: 'gaps' }); await indexes(); console.log('seeded in', await seed('test-only-pass1', 0.3), 'ms')
const admin = await col('user').findOne({ role: 'Administrator' }), finance = await col('user').findOne({ role: 'Finance' }), act = (k, d, key, p, u = admin) => runAction(k, d._id ?? d, key, p, u), org = await col('org').findOne({ partyTypes: 'Customer' })
const bal = async code => (await journal()).filter(e => e.code === code).reduce((s, e) => s + e.debit - e.credit, 0), balanced = async () => near((await journal()).reduce((s, e) => s + e.debit - e.credit, 0), 0, 'ledger')
const invoice = async (price, more = {}) => { const d = await create('proforma', { customer: org._id, date: today(), lines: [{ description: 'Test', qty: 1, price, exRate: 1 }], ...more }, admin); await act('proforma', d, 'approveInvoice'); return get('proforma', d._id) }, account = code => col('account').findOne({ code })

await ok('the top-up adds once and changes nothing the second time', async () => {
  const count = async () => Promise.all(['uom', 'transportModeM', 'asset', 'pdc', 'account', 'volumetric'].map(k => col(k).countDocuments())), a = await count(); assert.ok(a.every(Boolean)); await topUp(); await db.collection('meta').deleteOne({ _id: 'topup-masters' }); await topUp(); assert.deepEqual(await count(), a); await balanced()
})
await ok('an asset is booked line by line and leaves the accounts as a draft', async () => {
  const [fixed, worn, exp] = await Promise.all(['1500', '1510', '6300'].map(bal)), a = await create('asset', { name: 'Test van', kind: 'Asset', value: 1200, acquired: addMonths(today(), -3), count: 12, interval: '1' }, finance); assert.equal(a.schedule.length, 12); near(await bal('1500'), fixed)
  await act('asset', a, 'confirmAsset', {}, finance); const d = await get('asset', a._id); assert.equal(d.state, 'Running'); assert.ok(d.posted >= 3 && d.posted <= 4); near(await bal('1500') - fixed, 1200); near(worn - await bal('1510'), d.posted * 100); near(await bal('6300') - exp, d.posted * 100); near(d.bookValue, 1200 - d.posted * 100); await balanced()
  await assert.rejects(update('asset', a._id, { value: 5 }, finance), /cannot be edited/); await act('asset', a, 'draftAsset'); near(await bal('1500'), fixed); await assert.rejects(create('asset', { name: 'x', kind: 'Asset', value: 10, method: 'Declining' }, admin), /factor/)
  const due = await bal('2200'), r = await create('asset', { name: 'Test contract', kind: 'Deferred Revenue', value: 600, acquired: addMonths(today(), 0) }, admin); await act('asset', r, 'confirmAsset'); const left = await get('asset', r._id); near(due - await bal('2200'), left.bookValue); await balanced(); assert.ok((await report('depreciationSchedule', {})).rows.some(x => x.name === 'Test contract'))
})
await ok('a post-dated cheque reaches the accounts only when it clears', async () => {
  const d = await invoice(500), cheque = addDays(today(), -1), before = await bal('1000'), id = idOf(await act('proforma', d, 'pdcPay', { chequeNo: '77', chequeDate: cheque })); assert.equal((await get('proforma', d._id)).due, 500); near(await bal('1000'), before)
  await act('pdc', id, 'depositPdc'); await assert.rejects(act('pdc', id, 'donePdc', { clearingDate: addDays(today(), -5) }), /cannot clear/); await act('pdc', id, 'donePdc', {}); assert.equal((await get('proforma', d._id)).due, 0); near(await bal('1000') - before, 500)
  const c = await get('pdc', id); assert.equal(c.state, 'Done'); await act('payment', c.payment.id, 'cancelPayment'); assert.equal((await get('pdc', id)).state, 'Bounced'); assert.equal((await get('proforma', d._id)).due, 500); near(await bal('1000'), before); await balanced()
})
await ok('closed periods stay as they are', async () => {
  const d = await invoice(300), old = await create('payment', { direction: 'Receipt', partner: org._id, amount: 50, date: addDays(today(), -10) }, admin); await act('payment', old, 'postPayment'); const l = await create('lockDate', { name: 'Month closed', date: addDays(today(), -5), active: true }, finance)
  await assert.rejects(create('lockDate', { name: 'x', date: addDays(today(), 3) }, finance), /future/); const late = await create('payment', { direction: 'Receipt', partner: org._id, amount: 20, date: addDays(today(), -8) }, admin); await assert.rejects(act('payment', late, 'postPayment'), /books are closed/)
  await assert.rejects(act('payment', old, 'cancelPayment'), /books are closed/); assert.equal((await get('payment', old._id)).state, 'Posted'); await act('proforma', d, 'payment', {}); assert.equal((await get('proforma', d._id)).due, 0); await assert.rejects(invoice(10, { date: addDays(today(), -6) }), /books are closed/)
  const other = await invoice(40); await act('proforma', other, 'adjustDoc'); near((await get('proforma', other._id)).due, 0); await update('lockDate', l._id, { active: false }, finance); await act('payment', old, 'cancelPayment'); await balanced()
})
await ok('transfers, refunds and drafts of payments', async () => {
  const [bank, petty] = await Promise.all([col('journal').findOne({ code: 'BNK' }), col('journal').findOne({ code: 'CSH' })]), a = await bal('1000'), b = await bal('1010'); await assert.rejects(create('payment', { direction: 'Internal Transfer', amount: 5, journal: bank._id, toJournal: bank._id }, admin), /two different/)
  const t = await create('payment', { direction: 'Internal Transfer', amount: 75, journal: bank._id, toJournal: petty._id }, admin); await act('payment', t, 'postPayment'); near(a - await bal('1000'), 75); near(await bal('1010') - b, 75); const cf = await report('cashFlowStatement', {}); near(cf.rows.at(-1).balance, await bal('1000') + await bal('1010')); assert.ok(!cf.rows.some(r => r.label === 'Transfers'))
  const ar = await bal('1100'), cash = await bal('1000'), p = await create('payment', { direction: 'Receipt', partner: org._id, amount: 90 }, admin); await act('payment', p, 'postPayment'); await assert.rejects(act('payment', p, 'refundPayment', { amount: 100 }), /up to 90/); const r = idOf(await act('payment', p, 'refundPayment', { amount: 90 })); near(await bal('1100'), ar); near(await bal('1000'), cash); assert.equal((await get('payment', p._id)).unallocated, 0)
  await assert.rejects(act('payment', p, 'draftPayment'), /refund first/); await act('payment', r, 'cancelPayment'); await act('payment', p, 'draftPayment'); assert.equal((await get('payment', p._id)).state, 'Draft'); await balanced()
})
await ok('taxes on an invoice, and a credit note that takes them back', async () => {
  const [inc, fixed] = await Promise.all([create('tax', { name: 'Incl 10', rate: 10, included: true, active: true }, admin), create('tax', { name: 'Fee 2', rate: 2, method: 'Fixed', active: true }, admin)])
  const d = await invoice(0, { lines: [{ description: 'A', qty: 1, price: 110, exRate: 1, tax: inc._id }, { description: 'B', qty: 4, price: 25, exRate: 1, tax: fixed._id }] }); assert.deepEqual([d.untaxed, d.taxTotal, d.total], [200, 18, 218])
  await act('proforma', d, 'createInvoice'); const c = await get('proforma', idOf(await act('proforma', d, 'creditNote', { amount: 109 }))); assert.deepEqual([c.untaxed, c.taxTotal, c.total], [100, 9, 109]); await balanced(); await assert.rejects(create('tax', { name: 'Empty', method: 'Group' }, admin), /Choose the taxes/)
})
await ok('freight masters change the lists of the whole program', async () => {
  const b = await create('basisM', { name: 'Pallet space', measure: 'Package', active: true }, admin); assert.ok(LISTS.basis.includes('Pallet space')); const h = await create('house', { customer: org._id, transportMode: 'AIR', shipmentType: 'EXP', cargoType: 'LSE', autoWeight: true, packages: [{ count: 3, weight: 2, weightUnit: 't', volume: 60, volumeUnit: 'm³' }] }, admin)
  near(h.grossWeight, 2000); near(h.chargeable, 60 * 166.67); assert.equal((await create('charge', { kind: 'revenue', house: h._id, partner: org._id, basis: 'Pallet space', rate: 10 }, admin)).amount, 30)
  await update('basisM', b._id, { active: false }, admin); assert.ok(!choices('basis').some(([x]) => x === 'Pallet space')); assert.ok(choices('basis', 'Pallet space').some(([x]) => x === 'Pallet space')); const v = await col('volumetric').findOne({ mode: 'AIR' }); await update('volumetric', v._id, { divided: 5000 }, admin); assert.equal(DIVISOR.AIR, 5000); near((await update('house', h._id, { marks: 'x' }, admin)).chargeable, 60 * 200)
  await assert.rejects(create('productSpec', { name: 'x', json: '{bad' }, admin), /not valid JSON/)
})
await ok('master charges are shared over the houses without losing a cent', async () => {
  const m = await create('master', { transportMode: 'SEA', shipmentType: 'EXP', cargoType: 'LCL' }, admin), hs = []; for (const w of [100, 100, 100]) hs.push(await create('house', { customer: org._id, transportMode: 'SEA', shipmentType: 'EXP', cargoType: 'LCL', grossWeight: w, master: m._id }, admin)); const vendor = await col('org').findOne({ partyTypes: 'Vendor' })
  await create('charge', { kind: 'cost', master: m._id, partner: vendor._id, units: 1, rate: 100, description: 'Handling' }, admin); await act('master', m, 'adjustCharges', { kind: 'cost', ratio: 'Gross Weight' }); const cs = await col('charge').find({ 'house.id': { $in: hs.map(h => h._id) } }).toArray(); assert.deepEqual(cs.map(c => c.amount), [33.33, 33.33, 33.34]); assert.equal(await col('charge').countDocuments({ 'master.id': m._id }), 0); assert.equal((await get('house', hs[0]._id)).fin.margin, -33.33)
  const bill = await get('bill', idOf(await act('house', hs[0], 'bill', {}))); await create('charge', { kind: 'cost', house: hs[0]._id, partner: vendor._id, units: 2, rate: 5, description: 'Later' }, admin); await act('bill', bill, 'addCharges'); assert.equal((await get('bill', bill._id)).total, 43.33); await act('bill', bill, 'rejectDraft', { reason: 'Wrong' }); assert.equal(await col('charge').countDocuments({ 'bill.id': bill._id }), 0)
})
await ok('containers, schedules, tariffs and targets', async () => {
  const s = await col('sailing').findOne({ etd: { $gte: today() }, vessel: { $ne: null } }), route = { transportMode: 'SEA', shipmentType: 'EXP', cargoType: 'FCL', originPort: s.originPort, destinationPort: s.destinationPort }, h = await create('house', { ...route, customer: org._id, containers: [{ type: 1, count: 2 }] }, admin); await act('house', h, 'fetchService'); assert.ok((await get('house', h._id)).voyageNo)
  const box = await create('containerNumber', { name: 'TSTU1234567' }, admin); await act('house', h, 'assignContainer', { container: link(box) }); assert.deepEqual((await get('house', h._id)).containers.map(c => [c.number ?? null, c.count]), [['TSTU1234567', 1], [null, 1]]); await assert.rejects(act('house', h, 'assignContainer', { container: link(box) }), /already/)
  const q = await create('quote', { ...route, customer: org._id }, admin); await act('quote', q, 'fetchSchedule'); assert.equal((await get('quote', q._id)).vesselPlans.length, 1)
  const t = await create('sellTariff', { name: 'Test', transportMode: 'SEA' }, admin); await act('sellTariff', t, 'fetchCharges'); assert.ok((await get('sellTariff', t._id)).charges.length > 3); await act('sellTariff', t, 'clearCharges'); assert.equal((await get('sellTariff', t._id)).charges.length, 0)
  const g = await col('target').findOne({ 'months.0': { $exists: true } }); if (g) { const was = g.months.map(m => m.value); await act('target', g, 'recompute'); assert.deepEqual((await get('target', g._id)).months.map(m => m.value), was) }
})
await ok('amounts in words and extra rights', () => {
  for (const [a, w] of [[1205.5, 'USD One thousand two hundred five and 50/100'], [0, 'USD Zero and 00/100'], [21, 'USD Twenty-one and 00/100'], [1e6, 'USD One million and 00/100'], [0.999, 'USD One and 00/100'], [-3, 'USD Minus three and 00/100'], [999999.99, 'USD Nine hundred ninety-nine thousand nine hundred ninety-nine and 99/100']]) assert.equal(inWords(a, 'USD'), w)
  assert.ok(!canWrite('Sales', 'sellTariff')); assert.ok(canWrite('Sales', 'sellTariff', ['Manage pricing'])); assert.ok(!canWrite('Sales', 'user', ['Manage pricing'])); assert.ok(!canWrite('Customer', 'sellTariff', ['Manage pricing']))
})
await ok('cash rounding and taxes with their own account', async () => {
  const five = await create('cashRounding', { name: 'Five cents', precision: 0.05, way: 'Nearest' }, admin), acc = await create('account', { code: '2150', name: 'City Tax', accType: 'Liability' }, admin), back = await create('account', { code: '2151', name: 'City Tax Refunds', accType: 'Liability' }, admin), tax = await create('tax', { name: 'City 7', rate: 7, active: true, account: acc._id, refundAccount: back._id }, admin)
  await assert.rejects(create('cashRounding', { name: 'x', precision: 0, way: 'Up' }, admin), /above zero/); const general = await bal('2100')
  const d = await invoice(0, { cashRounding: five._id, lines: [{ description: 'A', qty: 1, price: 10.03, exRate: 1, tax: tax._id }, { description: 'B', qty: 1, price: 3, exRate: 1 }] }); assert.deepEqual([d.untaxed, d.taxTotal, d.rounded, d.total, d.due], [13.03, 0.7, 0.02, 13.75, 13.75]); near(await bal('2150'), -0.7); near(await bal('2100'), general); await balanced()
  await update('cashRounding', five._id, { precision: 1 }, admin); await act('proforma', d, 'createInvoice'); assert.equal((await get('proforma', d._id)).total, 13.75)
  const c = await get('proforma', idOf(await act('proforma', d, 'creditNote', {}))); assert.equal(c.total, 13.75); near(await bal('2151'), 0.7); near(await bal('6900'), 0); await balanced(); await act('proforma', d, 'payment', {}).catch(() => {}); assert.equal((await get('proforma', d._id)).total, 13.75)
  const fee = await create('tax', { name: 'Fee 9', rate: 9, method: 'Fixed', active: true }, admin); await invoice(50, { lines: [{ description: 'F', qty: 2, price: 50, exRate: 1, tax: fee._id }] }); assert.equal((await report('taxReport', {})).rows.filter(r => r.label === 'Fee 9')[1].balance, 18)
})
await ok('entries post themselves on their date, bad ones say why', async () => {
  const [a, b] = await Promise.all([account('1000'), account('6000')]), body = { name: 'Rent', date: today(), autoPost: true, lines: [{ account: a._id, credit: 5 }, { account: b._id, debit: 5 }] }, good = await create('journalEntry', body, admin), later = await create('journalEntry', { ...body, date: addDays(today(), 1) }, admin), bad = await create('journalEntry', { ...body, lines: [{ account: a._id, credit: 5 }] }, admin)
  await autoPost(); assert.deepEqual((await Promise.all([good, later, bad].map(d => get('journalEntry', d._id)))).map(d => [d.state, d.autoPost]), [['Posted', true], ['Draft', true], ['Draft', false]]); await balanced()
})
await ok('rates of the central bank', async () => {
  const eur = await col('currency').findOne({ name: 'EUR' }) || await col('currency').findOne({ code: 'EUR' }), text = await readRates("<Cube time='2026-12-29'><Cube currency='USD' rate='1.25'/><Cube currency='GBP' rate='0.5'/></Cube>", null); assert.match(text, /2026-12-29/); const d = await get('currency', eur._id); assert.equal(d.rate, 0.8); assert.deepEqual(d.rates[0], { ...d.rates[0], date: '2026-12-29', rate: 0.8 }); await assert.rejects(readRates('<html>', null), /could not be read/)
})
await ok('the customer picks one mode of a multimodal quote', async () => {
  const [p, z] = await col('port').find().limit(2).toArray(), line = (legMode, sell) => ({ include: true, description: legMode, units: 1, buy: 1, sell, legMode }), q = await create('quote', { customer: org._id, date: today(), expiryDate: addDays(today(), 9), transportMode: 'SEA', shipmentType: 'EXP', cargoType: 'FCL', originPort: p._id, destinationPort: z._id, multimodalShipment: true, modes: [{ transportMode: 'AIR', cargoType: 'LSE' }], charges: [line('SEA', 100), line('AIR', 400)] }, admin)
  await update('quote', q._id, { state: 'Sent' }, admin, { internal: true }); await assert.rejects(act('quote', q, 'accept', { signedBy: 'A', mode: 'ROA' }), /not part/); await act('quote', q, 'accept', { signedBy: 'A', mode: 'AIR' }); const d = await get('quote', q._id); assert.deepEqual([d.state, d.transportMode, d.cargoType, d.acceptedMode, d.totals.revenue], ['Accepted', 'AIR', 'LSE', 'AIR', 400])
  const h = await get('house', idOf(await act('quote', q, 'toShipment'))); assert.equal(h.transportMode, 'AIR'); assert.deepEqual((await col('charge').find({ 'house.id': h._id, kind: 'revenue' }).toArray()).map(c => c.amount), [400])
})
await ok('small helpers: same tax ID, serial preview, analytic links, import history', async () => {
  await create('org', { name: 'One', vat: 'DUP-1' }, admin); assert.equal((await create('org', { name: 'Two', vat: 'DUP-1' }, admin)).sameVat, 'One'); assert.equal((await create('serialNumber', { name: 'S', prefix: 'A-', next: 7, size: 4 }, admin)).preview, 'A-0007')
  const a = await col('analyticAccount').findOne(); await invoice(10, { lines: [{ description: 'x', qty: 1, price: 10, exRate: 1, analytic: a._id }] }); const { search } = await import('./core.js'); assert.ok((await search('proforma', { domain: { 'lines.analytic.id': a._id } }, admin)).total >= 1)
  const h = await col('house').findOne(); assert.deepEqual((await importRows('house', [{ ref: h.ref, customerRef: 'Z' }], admin)).records, [h.ref])
})
console.log(`${n} of 16 checks passed`); assert.ok(await account('1500')); await close(); process.exit()
