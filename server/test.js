// End-to-end business checks on a throwaway in-memory database: node server/test.js
import assert from 'node:assert/strict'
import { DASHBOARDS, REPORT_LABELS, REPORT_PARAMS, MODELS, listEntries } from '../shared/schema.js'
import { close, col, connect, db } from './db.js'
import { clean, create, get, link, remove, search, today, update } from './core.js'
import { parseCsv, toCsv } from '../shared/csv.js'
import { ACTIONS, importRows, runAction } from './actions.js'
import { REPORTS, journal, report, targets } from './reports.js'
import { behind, dashboard, dropFavourite, favourites, periods, saveFavourite } from './dash.js'
import { indexes, seed } from './seed.js'
import { topUp } from './topup.js'

let n = 0
const ok = async (name, fn) => { try { await fn(); n++; console.log('ok  ', name) } catch (e) { process.exitCode = 1; console.log('FAIL', name, '\n    ', e.stack.split('\n').slice(0, 4).join('\n     ')) } }
const near = (a, b, m) => assert.ok(Math.abs(a - b) < 0.02, `${m || ''} ${a} vs ${b}`)
const idOf = r => +r.open.split('/')[2]

await connect({ memory: true, name: 'test' }); await indexes()
console.log('seeded in', await seed('test-only-pass1', 0.4), 'ms')
const [admin, sales, , ops, fin] = await col('user').find().sort({ _id: 1 }).toArray()
const act = (k, d, key, p, u = admin) => runAction(k, d._id ?? d, key, p, u), money = d => d.fin

await ok('every schema action has a server function, and the reverse', () => {
  for (const m of Object.values(MODELS)) assert.deepEqual(m.actions.map(a => a.key).sort(), Object.keys(ACTIONS[m.key] || {}).sort(), m.key)
  assert.deepEqual(Object.keys(REPORT_LABELS).sort(), Object.keys(REPORTS).sort())
})
await ok('ledger balances and balance sheet ties out', async () => {
  const es = await journal(); assert.ok(es.length > 100); near(es.reduce((s, e) => s + e.debit - e.credit, 0), 0)
  const { rows } = await report('balanceSheet', {}); near(rows.find(r => r.label === 'Assets').balance, rows.find(r => r.label === 'Liabilities + equity').balance)
  const tb = await report('trialBalance', { from: '2000-01-01' }); near(tb.totals.debit, tb.totals.credit)
  const aged = await report('agedReceivable', {}); near(aged.totals.total, tb.rows.find(r => r.code === '1100').close, 'AR')
  const ap = await report('agedPayable', {}); near(ap.totals.total, tb.rows.find(r => r.code === '2000').close, 'AP')
})
await ok('accounting reports: folded lines add up and agree with each other', async () => {
  const span = { from: '2000-01-01', to: '2099-12-31' }, r = (k, q) => report(k, { ...span, ...q }), close = async code => (await r('trialBalance')).rows.find(x => x.code === code).close
  const tb = await report('trialBalance', {}); near(tb.totals.openDebit, tb.totals.openCredit); near(tb.totals.closeDebit, tb.totals.closeCredit); near((await report('generalLedger', {})).totals.balance, 0)
  for (const [k, code, q] of [['customerStatement', '1100'], ['vendorStatement', '2000'], ['partnerLedger', '1100', { side: 'Receivable' }], ['partnerLedger', '2000', { side: 'Payable' }]]) { const x = await r(k, q); near(x.totals.balance, await close(code), k); let head, last; for (const l of x.rows) if (l.head) { if (last) near(last.balance, head.balance); head = l; last = null } else if (!l.sub) last = l }
  for (const [k, code] of [['outstandingCustomerStatement', '1100'], ['agedReceivable', '1100'], ['outstandingVendorStatement', '2000'], ['agedPayable', '2000']]) for (const basedOn of ['Due Date', 'Invoice Date']) { const x = await r(k, { basedOn }); near(x.totals.os ?? x.totals.total, await close(code), k); if (x.totals.b0 !== undefined) near([0, 1, 2, 3, 4, 5].reduce((s, i) => s + x.totals['b' + i], 0), x.totals.total) }
  assert.deepEqual((await report('agedReceivable', { days: 15 })).cols.filter(c => /^b[1-5]/.test(c.key)).map(c => c.label), ['1 - 15', '16 - 30', '31 - 45', '46 - 60', '> 60'])
  const plain = await r('invoiceAnalysis'), cat = await r('invoiceAnalysis', { invoiceBy: 'Product Category' }), grid = await r('invoiceAnalysis', { invoiceBy: 'Customer', invoiceCol: 'Month' }); near(plain.totals.untaxed, cat.totals.untaxed); near(plain.totals.untaxed, grid.totals.sum); assert.ok((await r('invoiceAnalysis', { side: 'Payable' })).rows.length && cat.rows.length > 1)
  const pl = (await r('profitLoss')).rows, at = l => pl.find(x => x.label === l).balance; near(pl.at(-1).balance, at('Income') - at('Cost of Revenue') - at('Expenses')); near((await r('balanceSheet')).rows.find(x => x.label === 'Unallocated Earnings').balance, pl.at(-1).balance)
})
await ok('all reports and dashboards run', async () => {
  await Promise.all(Object.keys(REPORTS).map(async k => { const r = await report(k, { from: '2020-01-01' }); assert.ok(r.title && r.cols.length && Array.isArray(r.rows), k) }))
  // every filter on every report, one at a time
  await Promise.all(Object.entries(REPORT_PARAMS).flatMap(([k, ps]) => ps.map(async f => { const v = f.type === 'sel' ? (listEntries(f.opt)[1] || listEntries(f.opt)[0])[0] : 1; const r = await report(k, { from: '2020-01-01', [f.key]: v }); assert.ok(Array.isArray(r.rows), `${k} ${f.key}`) })))
  const ts = await targets(null); assert.ok(ts.length && ts.every(t => t.target.revenue > 0 && t.actual.revenue > 0))
  await Promise.all(['shipment', 'quote', 'booking', 'onboarding'].map(x => dashboard(x, {}, admin)))
})
await ok('dashboards: View lists exactly the records a row counts, under every search', async () => {
  const Y = today().slice(0, 4), models = { quote: 'quote', shipment: 'house', booking: 'master', onboarding: 'org' }, viewed = async (name, s, c, r) => { const b = await behind({ name, card: c?.key, key: r?.key, s }, models[name], admin); return (await search(models[name], { named: b.named, limit: 1 }, admin, b.extra)).total }
  for (const [name, searches] of Object.entries({ quote: [{}, { named: ['Current Month', 'Draft'] }, { find: [{ field: 'state', value: 'acc' }] }, { find: [{ field: 'houseBl', value: 'p' }] }, { find: [{ field: 'jobNo', value: 'j' }] }], shipment: [{}, { named: ['Open House'], dates: [['date', ['q1', 'q4', 'y' + Y]]] }, { find: [{ field: 'transportMode', value: 'sea' }, { field: 'transportMode', value: 'air' }] }, { custom: [[{ field: 'teu', op: 'gte', value: 1 }]] }], booking: [{}, { find: [{ field: 'houses', value: 'h' }] }], onboarding: [{}, { named: ['Archived'] }, { named: ['Companies', 'Customer Invoices'] }] }))
    for (const s of searches) { const d = await dashboard(name, { s }, admin); let rows = 0; for (const c of d.items.filter(x => x.rows)) for (const r of c.rows) { rows++; const n = c.key === 'customer' && name === 'quote' ? r.nums.at(-1) : c.key === 'customer' && name === 'shipment' ? null : r.nums[0], got = await viewed(name, s, c, r); if (n === null) assert.ok(got > 0); else assert.equal(got, n, `${name} ${JSON.stringify(s)} ${c.title}: ${r.name}`); assert.ok(r.name.length === c.heads.length && r.name.every(Boolean)) } if (!Object.keys(s).length) assert.ok(rows > 1, name) }
  const all = await dashboard('shipment', { s: {} }, admin), byAgent = all.items.find(c => c.key === 'agent').rows.reduce((s, r) => s + r.nums[0], 0); assert.equal(byAgent, all.items[0].value); assert.equal(await viewed('shipment', {}), all.items[0].value)
  const bl = await col('house').findOne({ quote: { $ne: null } }); await col('house').updateOne({ _id: bl._id }, { $set: { hblNo: 'BLQUOTE7' } }); assert.equal((await dashboard('quote', { s: { find: [{ field: 'houseBl', value: 'blquote7' }] } }, admin)).items[0].value, 1)
  // The quote list: linked numbers, search by them, and the two forms of the agent report.
  const byBl = await search('quote', { custom: [{ field: 'houseBl', op: 'has', value: 'quote7' }] }, admin); assert.deepEqual([byBl.total, byBl.rows[0]._id, byBl.rows[0].houseBl, byBl.rows[0].hasDocs], [1, bl.quote.id, 'BLQUOTE7', 'No']); assert.equal((await search('quote', { custom: [{ field: 'jobNo', op: 'has', value: 'no such job' }] }, admin)).total, 0)
  const span = { from: '2000-01-01', to: '2099-12-31' }, lines = await report('salesAgentReport', span), sums = await report('salesAgentReport', { ...span, agentView: 'Totals per agent' }); assert.equal(lines.rows.filter(r => !r.head).length, await col('quote').countDocuments()); assert.equal(sums.rows.reduce((t, r) => t + r.quotes, 0), await col('quote').countDocuments())
  const mo = new Date().toISOString().slice(0, 7), goal = (await col('target').findOne()).months.find(l => l.period === mo && l.param === 'teu'); assert.ok((await targets(null, mo)).some(t => t.period === mo && t.target.teu === goal.value)); assert.deepEqual(await targets(null, '1999-01'), [])
  // a quote with a shipment is converted only while it is Accepted; vendor rate steps count as Draft
  const card = async k => Object.fromEntries((await dashboard('quote', { s: {} }, admin)).items.find(c => c.key === k).rows.map(r => [r.name[0], r.nums[0]])), was = await card('outcome'), won = await col('quote').findOne({ state: 'Accepted', convertedTo: { $nin: [null, ''] } }), put = state => col('quote').updateOne({ _id: won._id }, { $set: { state } })
  for (const st of ['Sent', 'Rejected']) { await put(st); assert.deepEqual(await card('outcome'), { ...was, 'Converted as Booking': was['Converted as Booking'] - 1 }) } await put('Accepted')
  const before = (await card('status')).Draft || 0; await put('Vendor Rate Submitted'); assert.equal((await card('status')).Draft, before + 1); assert.equal((await card('status'))['Vendor Rate Submitted'], undefined); await put('Accepted')
  for (const [h, ...keys] of DASHBOARDS.quote.excel) assert.ok(keys.every(k => MODELS.quote.fields[k] || ['ref', 'state'].includes(k)), h)
  // a chip taken off in a View list leaves the counted records as they are
  const cm = { named: ['Current Month'] }, tot = (await dashboard('quote', { s: cm }, admin)).items[0].value, left = async o => (await search('quote', { limit: 1 }, admin, (await behind({ name: 'quote', ...o }, 'quote', admin)).extra)).total; assert.equal(await left({ s: cm, chips: {} }), tot); assert.ok(await left({ s: {}, chips: cm }) === tot && tot < await left({ s: {} }))
  // filters of one group add up, groups narrow each other
  const total = async s => (await dashboard('quote', { s }, admin)).items[0].value, [d, a, both] = [await total({ named: ['Draft'] }), await total({ named: ['Accepted'] }), await total({ named: ['Draft', 'Accepted'] })]; assert.equal(d + a, both); assert.ok(await total({ named: ['Draft', 'My Quotes'] }) <= d)
  assert.deepEqual(periods(['m12', 'q1', 'y2025']), [['2025-12-01', '2026-01-01'], ['2025-01-01', '2025-04-01']]); assert.deepEqual(periods(['y2026', 'y2025']), [['2026-01-01', '2027-01-01'], ['2025-01-01', '2026-01-01']])
  for (const s of [{ dates: [['date', ['m13', 'y2026']]] }, { dates: [['pass', ['y2026']]] }, { find: [{ field: 'nope', value: 'x' }] }, { custom: [[{ field: 'state', op: '$where', value: 'x' }]] }, { find: 'x' }]) await assert.rejects(dashboard('shipment', { s }, admin), /Unknown filter/); await assert.rejects(behind({ name: 'quote' }, 'house', admin)); await assert.rejects(behind({ name: 'quote', card: 'user', key: '{"$ne":1}' }, 'quote', admin), /Unknown dashboard row/)
  // favourites: the default opens by itself, a shared one is seen by all, only its owner or an administrator deletes it
  const sales = await col('user').findOne({ role: 'Sales' }), s = { named: ['Rejected'] }; await saveFavourite('quote', { name: 'Lost', s, home: true, shared: true }, sales); assert.deepEqual((await dashboard('quote', {}, sales)).s, s); const f = (await favourites('quote', admin))[0]; assert.ok(f.shared && !f.mine)
  await assert.rejects(saveFavourite('quote', { name: 'Lost', s }, sales), /already/); await assert.rejects(dropFavourite('quote', f._id, await col('user').findOne({ role: 'Operations' })), /Only the person/); assert.equal((await dropFavourite('quote', f._id, admin)).length, 0)
})
await ok('every list searches, sorts and groups', async () => {
  for (const m of Object.values(MODELS)) { await search(m.key, { q: 'a.(', named: m.filters.map(f => f[0]), sort: { field: m.columns[0], dir: 1 } }, admin); for (const g of m.groupBy) await search(m.key, { groupBy: g }, admin) }
  const r = await search('house', { groupBy: 'transportMode' }, admin); assert.equal(r.groups.reduce((s, g) => s + g.count, 0), r.total)
})

await ok('report filters narrow, and a pivot adds up', async () => {
  const from = '2020-01-01', every = await report('customerWiseReport', { from }), sea = await report('salespersonWiseTeusAndProfitabilityReport', { from, transportMode: 'SEA' }), org = every.rows[0], id = (await col('org').findOne({ name: org.name }))._id
  assert.equal(sea.totals.count, await col('house').countDocuments({ transportMode: 'SEA', state: { $ne: 'Cancelled' }, date: { $lte: today() } }))
  const one = await report('customerWiseReport', { from, customer: id }); assert.deepEqual(one.rows, [org])
  const pv = await report('shipmentAnalysis', { from, rowBy: 'Customer', colBy: 'Month', measure: 'count' }); assert.equal(pv.totals.total, every.totals.count); assert.equal(pv.cols.slice(1, -1).reduce((s, c) => s + pv.totals[c.key], 0), every.totals.count)
  await assert.rejects(report('customerWiseReport', { customer: '{"$gt":0}' }), /not an option/); await assert.rejects(report('shipmentAnalysis', { rowBy: 'constructor' }), /not an option/)
})

let q
await ok('quote to vendor rates to approval to shipment', async () => {
  const org = await col('org').findOne({ partyTypes: 'Customer' }), vendor = await col('org').findOne({ partyTypes: 'Vendor' }), cm = await col('chargeMaster').findOne({ code: 'OFR' })
  q = await create('quote', { customer: org._id, transportMode: 'SEA', shipmentType: 'EXP', cargoType: 'FCL', approver: admin._id, currency: 1, charges: [{ include: true, charge: cm._id, units: 2, buy: 100, sell: 150 }, { include: false, units: 1, buy: 1, sell: 999 }] }, sales)
  assert.deepEqual(q.totals, { revenue: 300, cost: 200, profit: 100, margin: 33.33 }); assert.equal(q.customer.name, org.name)
  await act('quote', q, 'rateRequest', { vendors: [link(vendor)] }, sales); const rr = await col('rateRequest').findOne({ 'quote.id': q._id })
  await assert.rejects(act('rateRequest', rr, 'submitRate'), /buy rate/)
  await update('rateRequest', rr._id, { charges: [{ charge: cm._id, units: 2, buy: 90 }] }, sales); await act('rateRequest', rr, 'submitRate')
  let x = await get('quote', q._id); assert.equal(x.state, 'Vendor Rate Submitted'); assert.equal(x.vendorRates[0].total, 180)
  await update('quote', q._id, { vendorRates: [{ ...x.vendorRates[0], selected: true }] }, sales); await act('quote', q, 'selectVendor'); assert.equal((await get('quote', q._id)).totals.cost, 180)
  await assert.rejects(act('quote', q, 'publish', {}, sales), /must approve/); await act('quote', q, 'sendForApproval', {}, sales); await assert.rejects(act('quote', q, 'approve', {}, sales), /approver/)
  await act('quote', q, 'approve'); await act('quote', q, 'publish', {}, sales); await act('quote', q, 'accept', {}, sales)
  const h = await get('house', idOf(await act('quote', q, 'toShipment', {}, sales))); assert.deepEqual([money(h).estRev, money(h).estCost], [300, 180]); await assert.rejects(act('quote', q, 'toShipment'), /already converted/)
  q.house = h._id
})
await ok('shipment to invoice to payment, no double invoicing', async () => {
  const twice = await Promise.allSettled([act('house', q.house, 'proforma'), act('house', q.house, 'proforma')]); assert.deepEqual(twice.map(r => r.status), ['fulfilled', 'rejected'])
  const id = idOf(twice[0].value), c = await col('charge').findOne({ 'proforma.id': id }); await assert.rejects(update('charge', c._id, { rate: 1 }, ops), /already on/); await assert.rejects(remove('charge', c._id, ops), /already on/)
  await act('proforma', id, 'approveInvoice', {}, fin); await assert.rejects(update('proforma', id, { dueDate: today() }, fin), /cannot be edited/)
  await assert.rejects(act('proforma', id, 'payment', { amount: 1e6 }), /up to/); await assert.rejects(act('proforma', id, 'payment', { amount: -5 }), /up to/)
  await act('proforma', id, 'payment', { amount: 100 }, fin); await assert.rejects(act('proforma', id, 'cancelInvoice'), /has payments/)
  const h = await get('house', q.house); assert.equal(h.fin.actRev, 300); assert.equal(h.fin.dueRev, 200)
})
await ok('vendor bill request, bill, debit note, allocation', async () => {
  const cost = await col('charge').findOne({ 'house.id': q.house, kind: 'cost' }), req = idOf(await act('house', q.house, 'billRequest', { vendor: cost.partner })); await act('vendorBillRequest', req, 'uploadBill', { billNumber: 'X1', total: 180 })
  const bill = idOf(await act('vendorBillRequest', req, 'approveBill')); await assert.rejects(act('vendorBillRequest', req, 'approveBill'), /Not available/); assert.equal((await get('bill', bill)).total, 180)
  await assert.rejects(act('bill', bill, 'post'), /Attach the vendor invoice/); await db.collection('files').insertOne({ model: 'bill', id: bill, name: 'x.pdf', size: 1 })
  await act('bill', bill, 'post'); await act('bill', bill, 'debitNote', { amount: 30, reason: 'Short' }); await assert.rejects(act('bill', bill, 'debitNote', { amount: 151 }), /up to/)
  await act('bill', bill, 'allocate'); assert.equal((await get('bill', bill)).due, 150); const h = await get('house', q.house); assert.deepEqual([h.fin.actCost, h.fin.dueCost], [150, 150])
  const es = await journal(); near(es.reduce((s, e) => s + e.debit - e.credit, 0), 0)
})
await ok('master, attach, re-export, cancel needs a reason', async () => {
  const m = idOf(await act('house', q.house, 'createMaster')); assert.equal((await get('master', m)).houseCount, 1); const other = await col('house').findOne({ master: null, _id: { $ne: q.house } })
  await act('master', m, 'attachHouses', { ids: [q.house, other._id] }); assert.equal((await get('master', m)).houseCount, 2); await act('master', m, 'attachHouses', { ids: [q.house] }); assert.equal((await get('master', m)).houseCount, 1)
  await assert.rejects(act('house', other, 'changeStatus', { state: 'Cancelled' }), /reason/); await assert.rejects(act('house', other, 'changeStatus', { state: 'Nope' }), /Choose/)
})
await ok('invoice number, credit note, ledger stays balanced', async () => {
  const org = await col('org').findOne({ partyTypes: 'Customer' }), tax = await col('tax').findOne({ rate: 5, use: 'Sales' }), p = await create('proforma', { customer: org._id, lines: [{ description: 'Hire', qty: 2, price: 100, tax: tax._id }] }, fin); assert.equal(p.total, 210)
  await assert.rejects(act('proforma', p, 'creditNote', { amount: 10 }), /Not available/); await act('proforma', p, 'approveInvoice'); await act('proforma', p, 'createInvoice'); assert.match((await get('proforma', p._id)).invoiceNo, /^INV\/\d{4}\/\d{5}$/); await assert.rejects(act('proforma', p, 'createInvoice'), /Not available/)
  const cn = await get('proforma', idOf(await act('proforma', p, 'creditNote', { amount: 105 }))); assert.deepEqual([cn.untaxed, cn.taxTotal, cn.due], [100, 5, 0]); assert.equal((await get('proforma', p._id)).due, 105)
  await act('proforma', p, 'payment', {}); const rest = await get('proforma', idOf(await act('proforma', p, 'creditNote', {}))); assert.equal(rest.due, 105); await assert.rejects(act('proforma', p, 'creditNote', { amount: 1 }), /up to/)
  const es = await journal(); near(es.reduce((s, e) => s + e.debit - e.credit, 0), 0); const tb = await report('trialBalance', {}), aged = await report('agedReceivable', {}); near(aged.totals.total, tb.rows.find(r => r.code === '1100').close, 'AR')
  await act('proforma', rest, 'payment', {}); assert.equal((await get('proforma', rest._id)).due, 0) // refund
})
await ok('containers, MAWB stock, targets and units', async () => {
  const h = await create('house', { transportMode: 'SEA', shipmentType: 'EXP', cargoType: 'FCL', autoWeight: true, containers: [{ number: 'tstu 100001-9', count: 1, weight: 2, weightUnit: 't' }] }, ops); assert.equal(h.grossWeight, 2000); let c = await col('containerNumber').findOne({ name: 'TSTU1000019' }); assert.deepEqual([c.linked, c.state], [1, 'In Use'])
  await update('house', h._id, { containers: [] }, ops); c = await col('containerNumber').findOne({ name: 'TSTU1000019' }); assert.deepEqual([c.linked, c.state], [0, 'Available'])
  const air = await col('carrier').findOne({ mode: 'AIR' }), s = await col('mawbStock').findOne({ 'airline.id': air._id }), m = await create('master', { transportMode: 'AIR', airline: air._id }, ops), free = s.numbers.find(x => x.status === 'Free').number
  assert.equal(+free.slice(-1), +free.slice(-8, -1) % 7); await act('master', m, 'assignMawb'); assert.equal((await get('master', m._id)).mbl, free); await assert.rejects(act('master', m, 'assignMawb'), /any more/); await assert.rejects(update('mawbStock', s._id, { count: 1 }, admin), /cannot be edited/)
  const t = await create('target', { agent: sales._id, from: '2026-01-10', to: '2026-03-20', revenue: 300 }, admin); await act('target', t, 'targetLines'); assert.deepEqual((await get('target', t._id)).months.map(x => [x.period, x.value]), [['2026-01', 100], ['2026-02', 100], ['2026-03', 100]])
})
await ok('statuses follow the mode and extra rights', async () => {
  const h = await create('house', { transportMode: 'SEA' }, ops); assert.equal(h.state, 'Created'); await assert.rejects(act('house', h, 'changeStatus', { state: 'HAWB Generated' }), /does not apply/); await assert.rejects(act('house', h, 'changeStatus', { state: 'Job Close', reason: 'x' }, ops), /next step is/)
  const lead = { ...ops, rights: ['Skip status steps', 'Close with open billing'] }; await assert.rejects(act('house', h, 'changeStatus', { state: 'Job Close' }, lead), /reason/); await act('house', h, 'changeStatus', { state: 'Job Close', reason: 'Test job' }, lead); assert.equal((await get('house', h._id)).closedOn, today())
  await assert.rejects(act('house', h, 'changeStatus', { state: 'Completed', reason: 'x' }, ops), /closed/); await act('house', h, 'changeStatus', { state: 'Completed', reason: 'x' }, { ...lead, rights: [...lead.rights, 'Reopen closed jobs'] })
})
await ok('shipment lists search linked numbers and rail uses the lorry receipt', async () => {
  const m = await create('master', { transportMode: 'SEA', mbl: 'MBLFIND77', containers: [{ number: 'TSTU2000029', count: 3 }], trucks: [{ truckNumber: 'T-1' }] }, ops), h = await create('house', { transportMode: 'SEA', master: m._id, hblNo: 'HBLFIND77' }, ops), ids = async (k, field, value) => (await search(k, { custom: [{ field, op: 'has', value }] }, ops)).rows.map(r => r._id)
  assert.deepEqual([m.containerCount, m.truckCount, m.baseCurrency], [3, 1, 'USD'])
  for (const [k, field, value, id] of [['house', '*', 'hblfind77', h._id], ['house', 'masterNo', 'mblfind77', h._id], ['master', 'houses', 'hblfind77', m._id], ['master', 'containers.number', 'tstu2000029', m._id]]) assert.deepEqual(await ids(k, field, value), [id], field)
  for (const k of ['house', 'job']) { const p = await col('proforma').findOne({ [k]: { $ne: null } }); assert.deepEqual(await ids(k, 'invoices', p.ref), [p[k].id]) }
  await assert.rejects(ids('house', 'houses', 'x'), /Unknown filter/)
  const r = await create('house', { transportMode: 'RAIL', lrNo: 'LR-77' }, ops); assert.equal(r.hblNo, 'LR-77'); for (const state of ['Booked', 'Confirmed']) await act('house', r, 'changeStatus', { state }, ops); await assert.rejects(act('house', r, 'changeStatus', { state: 'HBL Generated' }), /does not apply/); await act('house', r, 'changeStatus', { state: 'HLR Generated' }, ops)
})
await ok('invoices and bills are sent first, then approved', async () => {
  const cust = await col('org').findOne({ partyTypes: 'Customer' }), eur = await col('currency').findOne({ code: 'EUR' }), lines = [{ description: 'Stand', qty: 2, price: 100, exRate: 1.25 }]
  const p = await create('proforma', { customer: cust._id, currency: eur._id, lines }, admin), now = k => (id => get(k, id)); await assert.rejects(act('proforma', p, 'createInvoice'), /Not available/)
  assert.deepEqual([p.lines[0].unitPrice, p.lines[0].currency.id, p.total, p.totalCur, p.baseCurrency], [125, eur._id, 250, 200, 'USD'])
  await act('proforma', p, 'sendInvoice'); let d = await now('proforma')(p._id); assert.deepEqual([d.state, d.booked], ['Sent', false]); for (const a of ['createInvoice', 'payment']) await assert.rejects(act('proforma', p, a, { amount: 1 }), /Not available/)
  await act('proforma', p, 'approveInvoice'); d = await now('proforma')(p._id); assert.deepEqual([d.state, d.booked], ['Approved', true]); await act('proforma', p, 'sendInvoice'); assert.equal((await now('proforma')(p._id)).state, 'Approved')
  const b = await create('bill', { vendor: cust._id, currency: eur._id, dueDate: today() }, admin), bill = () => now('bill')(b._id), from = await create('bill', { vendor: cust._id, currency: eur._id, dueDate: today(), lines }, admin); await assert.rejects(act('bill', b, 'sendBill'), /at least one line/)
  await act('bill', b, 'autoComplete', { bill: link(from) }); assert.equal((await bill()).totalCur, 200); await act('bill', b, 'sendBill'); assert.deepEqual([(await bill()).state, (await bill()).booked], ['Sent', false]); await assert.rejects(update('bill', b._id, { reference: 'x' }, admin), /cannot be edited/)
  await act('bill', b, 'rejectSent', { reason: 'Wrong price' }); assert.deepEqual([(await bill()).state, (await bill()).lines.length], ['Draft', 1]); await act('bill', b, 'sendBill'); await assert.rejects(act('bill', b, 'approveBill'), /Attach the vendor invoice/); await db.collection('files').insertOne({ _id: 'approve-test', model: 'bill', id: b._id }); await act('bill', b, 'approveBill'); assert.deepEqual([(await bill()).state, (await bill()).booked, (await bill()).label], ['Posted', true, b.ref])
  await topUp(); await col('proforma').updateOne({ _id: p._id }, { $set: { state: 'Sent', baseCurrency: null, totalCur: null } }); await db.collection('meta').deleteOne({ _id: 'topup-7' }); await topUp(); d = await now('proforma')(p._id); assert.deepEqual([d.state, d.totalCur], ['Approved', 200]) // records of the older version
})
await ok('prospect to opportunity to vendor rates', async () => {
  const p = await create('prospect', { name: 'Fig Fair', email: 'fig@example.com' }, sales), l = await get('lead', idOf(await act('prospect', p, 'createLead'))); assert.equal(l.prospect.id, p._id)
  const o = await create('opportunity', { customer: l.customer.id, transportMode: 'SEA', packages: [{ count: 3, weight: 10, volume: 1 }] }, sales), v = await col('org').findOne({ partyTypes: 'Vendor' }); assert.equal(o.packages[0].totalWeight, 30)
  await act('opportunity', o, 'rateRequest', { vendors: [link(v)] }, sales); const r = await col('rateRequest').findOne({ 'opportunity.id': o._id }); await update('rateRequest', r._id, { charges: r.charges.map(c => ({ ...c, buy: 50, units: 1 })) }, sales); await act('rateRequest', r, 'submitRate'); assert.ok((await get('opportunity', o._id)).vendorRates[0].total > 0)
  await act('opportunity', o, 'sendPricing', {}, sales); await assert.rejects(act('opportunity', o, 'approvePricing', {}, sales), /approver/); await act('opportunity', o, 'approvePricing')
})
await ok('input is checked', async () => {
  await assert.rejects(create('house', { transportMode: 'BOAT' }, ops), /not an option/); await assert.rejects(create('org', {}, ops), /Name is required/); await assert.rejects(create('house', { customer: 999999 }, ops), /no longer exists/)
  assert.deepEqual(clean(MODELS.org, { name: { $gt: '' }, $where: 'x', state: 'Draft', rev: 9 }), { name: '[object Object]' }); await assert.rejects(search('house', { custom: [{ field: '__proto__', op: 'is', value: 1 }] }, admin), /Unknown/); await assert.rejects(search('house', { domain: { 'customer.id': { $gt: 0 } } }, admin), /Unknown/)
  const o = await col('org').findOne(); await assert.rejects(update('org', o._id, { rev: o.rev - 1, name: 'x' }, ops), /Someone else/); await assert.rejects(update('user', admin._id, { role: 'Sales' }, admin), /administrator/)
  assert.deepEqual(parseCsv('a,b\r\n"x, ""y""",2\n'), [['a', 'b'], ['x, "y"', '2']]); assert.equal(toCsv([['=1+1', -2]]), "\uFEFF'=1+1,-2")
})
await ok('CSV mapping imports and reports bad rows', async () => {
  const m = await create('mapping', { name: 'T', model: 'org' }, admin); await act('mapping', m, 'scan', { csv: 'Name,Email,Country\nFig Events,fig@example.com,India\nBad,nope,India' }); const run = await get('etlRun', idOf(await act('mapping', m, 'runImport'))); assert.deepEqual([run.created, run.failed], [1, 1]); assert.match(run.errors, /Row 2: Email/)
  const h = await col('house').findOne(); assert.deepEqual(await importRows('house', [{ ref: h.ref, customerRef: 'PO-9' }, { ref: 'nope' }], ops), { created: 0, updated: 1, errors: ['Row 2: Reference "nope" not found'], records: [h.ref] }); assert.equal((await get('house', h._id)).customerRef, 'PO-9')
})
console.log(n, 'checks passed'); await db.dropDatabase(); await close(); process.exit()
