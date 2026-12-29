// Checks of the guided flow, credit, payments, tariffs, country rules, branches, files and the portal rules: node server/test-features.js
import assert from 'node:assert/strict'
import { close, col, connect, db } from './db.js'
import { addDays, create, get, link, today, update } from './core.js'
import { runAction } from './actions.js'
import { groundRent, openBilling, readInvoice, readPackages, tlv } from './features.js'
import { actionCentre, flow, journal, report } from './reports.js'
import { nextRun, runSchedule } from './jobs.js'
import { openApi } from './openapi.js'
import { pdfText, reportPdf } from './pdf.js'
import { indexes, seed } from './seed.js'

let n = 0
const ok = async (name, fn) => { try { await fn(); n++; console.log('ok  ', name) } catch (e) { process.exitCode = 1; console.log('FAIL', name, '\n    ', e.stack.split('\n').slice(0, 5).join('\n     ')) } }
const near = (a, b, m) => assert.ok(Math.abs(a - b) < 0.02, `${m || ''} ${a} vs ${b}`), idOf = r => +r.open.split('/')[2]

await ok('small rules: slabs, documents, codes, schedule', () => {
  const w = { freeDays: 3, slabs: [{ fromDay: 1, toDay: 5, rate: 2, basis: 'Per day' }, { fromDay: 6, rate: 3, basis: 'Per day and container' }] }
  assert.deepEqual(groundRent(w, { containers: [{ count: 2 }] }, '2026-01-01', '2026-01-11'), { days: 7, amount: 5 * 2 + 2 * 3 * 2 }); assert.equal(groundRent(w, {}, '2026-01-01', '2026-01-03').amount, 0)
  const i = readInvoice('Invoice No: FS-2291\nDate: 04/12/2026\nDue date: 03 Jan 2027\nOcean freight 2 x 1,450.00 2,900.00\nDocumentation fee 35.00\nSubtotal 2,935.00\nTotal 2,935.00'); assert.deepEqual([i.number, i.date, i.due, i.total, i.lines.length, i.lines[0].qty, i.lines[0].price], ['FS-2291', '2026-12-04', '2027-01-03', 2935, 2, 2, 1450])
  assert.deepEqual(readPackages('Packing list\n4 pallets 820 kg 5.2 m3\n12 x flight cases 1,240.5 kgs 9 cbm').map(p => [p.count, p.weight, p.volume]), [[4, 820, 5.2], [12, 1240.5, 9]])
  assert.equal(tlv(['Bobs Records']), 'AQxCb2JzIFJlY29yZHM='); assert.equal(nextRun({ frequency: 'Daily', hour: 7 }, '2026-12-29T08:00'), '2026-12-30T07:00'); assert.equal(nextRun({ frequency: 'Weekly', hour: 7 }, '2026-12-29T08:00'), '2027-01-04T07:00'); assert.equal(nextRun({ frequency: 'Monthly', hour: 7 }, '2026-12-29T08:00'), '2027-01-01T07:00')
  const pdf = reportPdf({ title: 'Test (1)', from: 'a', to: 'b', cols: [{ key: 'x', label: 'Name' }, { key: 'y', label: 'Amount', type: 'money' }], rows: [{ x: 'Ocean freight', y: 1450 }] }); assert.match(pdfText(pdf), /Ocean freight\s+1,450\.00/)
})

await connect({ memory: true, name: 'features' }); await indexes(); console.log('seeded in', await seed('test-only-pass1', 0.4), 'ms')
const [admin, sales, , ops, fin] = await col('user').find().sort({ _id: 1 }).toArray(), act = (k, d, key, p, u = admin) => runAction(k, d._id ?? d, key, p, u), org = await col('org').findOne({ partyTypes: 'Customer' }), balanced = async () => { const es = await journal(); near(es.reduce((s, e) => s + e.debit - e.credit, 0), 0, 'ledger'); const { rows } = await report('balanceSheet', {}); near(rows.find(r => r.label === 'Assets').balance, rows.find(r => r.label === 'Liabilities + equity').balance, 'balance sheet') }

await ok('opportunity ends as won or lost with a reason', async () => {
  const o = await create('opportunity', { customer: org._id, transportMode: 'SEA' }, sales); await assert.rejects(act('opportunity', o, 'changeStatus', { state: 'Closed' }, sales), /Won or Lost/); await assert.rejects(act('opportunity', o, 'changeStatus', { state: 'Closed', outcome: 'Lost' }, sales), /reason/)
  await act('opportunity', o, 'changeStatus', { state: 'Closed', outcome: 'Lost', lostReason: 'Price' }, sales); assert.deepEqual([(await get('opportunity', o._id)).outcome, (await get('opportunity', o._id)).closedOn], ['Lost', today()]); await act('opportunity', o, 'changeStatus', { state: 'Open' }, sales); assert.equal((await get('opportunity', o._id)).outcome, null)
})
await ok('a job closes only when it is invoiced and billed', async () => {
  const h = await create('house', { customer: org._id, transportMode: 'ROA', state: 'Arrived' }, ops, { internal: true }); await assert.rejects(act('house', h, 'changeStatus', { state: 'Completed' }, ops), /no charges/)
  const c = await create('charge', { kind: 'revenue', house: h._id, partner: org._id, units: 1, rate: 400 }, ops); await act('house', h, 'changeStatus', { state: 'Completed' }, ops); await assert.rejects(act('house', h, 'changeStatus', { state: 'Job Close' }, ops), /not on a pro forma/)
  const p = idOf(await act('house', h, 'proforma', {})); await act('proforma', p, 'approveInvoice'); await assert.rejects(act('house', h, 'changeStatus', { state: 'Job Close' }, ops), /not invoiced/); await act('proforma', p, 'createInvoice'); assert.deepEqual(await openBilling('house', h), [])
  assert.equal((await get('house', h._id)).billing, 'Payment pending'); await act('house', h, 'changeStatus', { state: 'Job Close' }, ops); assert.equal((await get('house', h._id)).closedOn, today()); assert.ok(c)
  const f = await flow('house', h._id); assert.deepEqual(f.steps.find(s => s.kind === 'proforma').docs.map(d => d.id), [p])
})
await ok('credit limit stops a booking unless someone may override it', async () => {
  const o = await create('org', { name: 'Tiny Credit Fair', partyTypes: ['Customer'] }, admin), h = await create('house', { customer: o._id, transportMode: 'SEA' }, ops); await create('charge', { kind: 'revenue', house: h._id, partner: o._id, units: 1, rate: 150 }, ops); await act('org', o, 'setCredit', { creditLimit: 100 }, fin)
  await assert.rejects(act('house', h, 'changeStatus', { state: 'Booked' }, ops), /credit limit of 100/); await assert.rejects(act('org', o, 'setCredit', { creditLimit: 500 }, sales), /finance/); await act('org', o, 'setCredit', { creditLimit: 500 }, fin); await act('house', h, 'changeStatus', { state: 'Booked' }, ops)
  await assert.rejects(create('org', { name: 'tiny credit fair ' }, admin), /already/)
})
await ok('payments: allocate, no job, cancel, ledger balanced', async () => {
  const bill = async price => { const p = await create('proforma', { customer: org._id, date: addDays(today(), -5), lines: [{ description: 'x', qty: 1, price }] }, fin); await act('proforma', p, 'approveInvoice'); await act('proforma', p, 'createInvoice'); return p._id }, o2 = await create('org', { name: 'Payment Test Co', partyTypes: ['Customer'] }, admin), a = await create('proforma', { customer: o2._id, lines: [{ description: 'x', qty: 1, price: 300 }] }, fin); assert.ok(await bill(10))
  await act('proforma', a, 'approveInvoice'); await act('proforma', a, 'createInvoice'); const p = await create('payment', { direction: 'Receipt', partner: o2._id, amount: 500, date: today() }, fin); await act('payment', p, 'postPayment', {}, fin); await balanced()
  await act('payment', p, 'allocatePayment', {}, fin); let d = await get('proforma', a._id); assert.deepEqual([d.state, d.due], ['Paid', 0]); assert.equal((await get('payment', p._id)).unallocated, 200); await balanced()
  await act('payment', p, 'cancelPayment', {}, fin); d = await get('proforma', a._id); assert.deepEqual([d.state, d.due], ['Invoiced', 300]); await balanced()
  const rent = await col('account').findOne({ code: '6100' }), r = await create('payment', { direction: 'Payment', account: rent._id, amount: 70, date: today() }, fin); await act('payment', r, 'postPayment', {}, fin); await balanced()
  const e = await create('journalEntry', { name: 'Test', date: today(), lines: [{ account: rent._id, debit: 10 }, { account: rent._id, credit: 9 }] }, fin); await assert.rejects(act('journalEntry', e, 'postEntry', {}, fin), /must be equal/)
})
await ok('work in progress accounting and cash flow tie out', async () => {
  const total = async () => (await report('profitLoss', { from: '2020-01-01' })).rows.at(-1).balance, off = await total(); await col('setting').updateOne({ code: 'wipAccounting' }, { $set: { value: 'Yes' } }); await balanced(); assert.notEqual(await total(), off); await col('setting').updateOne({ code: 'wipAccounting' }, { $set: { value: 'No' } })
  const cf = await report('cashFlowStatement', {}), tb = await report('trialBalance', {}); near(cf.rows.at(-1).balance, tb.rows.filter(r => ['1000', '1010'].includes(r.code)).reduce((s, r) => s + r.close, 0)); const s3 = await report('scheduleIiiBalanceSheet', {}), at = l => s3.rows.find(r => r.label === l).balance; near(at('I. Equity and liabilities'), at('II. Assets'))
  for (const c of await col('company').find().toArray()) { const { rows } = await report('balanceSheet', { company: c._id }); near(rows.find(r => r.label === 'Assets').balance, rows.find(r => r.label === 'Liabilities + equity').balance, c.name) }
})
await ok('tariff by weight, minimum and carrier charge', async () => {
  const air = await col('carrier').findOne({ name: 'Skylark Cargo' }), of = async kg => { const q = await create('quote', { customer: org._id, transportMode: 'AIR', shipmentType: 'EXP', cargoType: 'LSE', carrier: air._id, chargeable: kg, grossWeight: kg }, sales); await act('quote', q, 'fetchBuy', {}, sales).catch(e => { throw new Error(`fetchBuy: ${e.message}`) }); return (await get('quote', q._id)).charges }
  const c = (await of(500)).find(x => x.note === 'Rate by chargeable weight'); assert.deepEqual([c.units, c.buy], [500, 3.1]); assert.equal((await of(1500)).find(x => x.note === 'Rate by chargeable weight').buy, 2.75); const small = (await of(20)).find(x => /Minimum/.test(x.note || '')); assert.deepEqual([small.units, small.buy], [1, 120])
})
await ok('India splits GST, exports are zero-rated, e-invoices are built', async () => {
  const india = await col('company').findOne({ code: 'PEI' }), ksa = await col('company').findOne({ code: 'PES' }), IN = await col('country').findOne({ code: 'IN' }), [mh, ka] = await Promise.all(['Maharashtra', 'Karnataka'].map(name => col('fedState').findOne({ name }))), gst = await col('tax').findOne({ name: 'GST 18%' })
  const make = async (name, extra, company) => { const o = await create('org', { name, partyTypes: ['Customer'], vat: 'X1', ...extra }, admin), h = await create('house', { customer: o._id, transportMode: 'SEA', company: company._id }, ops); await create('charge', { kind: 'revenue', house: h._id, partner: o._id, units: 1, rate: 1000, tax: gst._id }, ops); return get('proforma', idOf(await act('house', h, 'proforma', {}))) }
  const same = await make('Pune Fair', { country: IN._id, stateName: mh._id }, india); assert.deepEqual([same.gstTax, same.cgst, same.sgst, same.igst, same.total], ['CGST + SGST', 90, 90, 0, 1180]); const other = await make('Bengaluru Expo', { country: IN._id, stateName: ka._id }, india); assert.deepEqual([other.gstTax, other.igst], ['IGST', 180])
  const abroad = await make('Oslo Expo', { country: (await col('country').findOne({ code: 'DE' }))._id }, india); assert.deepEqual([abroad.gstTax, abroad.taxTotal], ['Zero-rated export', 0]); await act('proforma', same, 'approveInvoice'); await act('proforma', same, 'createInvoice'); await act('proforma', same, 'eInvoice'); const d = await get('proforma', same._id); assert.match(d.eRef, /^[0-9a-f]{64}$/); assert.match(d.eStatus, /simulated/)
  const sa = await make('Jeddah Live', {}, ksa); await act('proforma', sa, 'approveInvoice'); await act('proforma', sa, 'createInvoice'); await act('proforma', sa, 'eInvoice'); assert.equal(Buffer.from((await get('proforma', sa._id)).eCode, 'base64')[0], 1)
})
await ok('milestones: required, in step with the master, late list', async () => {
  const h = await create('house', { customer: org._id, transportMode: 'SEA', date: addDays(today(), -9), etd: addDays(today(), -6), eta: addDays(today(), 9) }, ops); assert.ok(h.milestones.find(m => m.event === 'Departed' && m.due === addDays(today(), -5))); assert.ok((await report('lateMilestoneReport', { from: '2020-01-01' })).rows.some(r => r.ref === h.ref && r.event === 'Departed'))
  const m = idOf(await act('house', h, 'createMaster')); await update('master', m, { milestones: [{ event: 'Departed', adt: `${today()}T08:00` }] }, ops); assert.equal((await get('house', h._id)).milestones.find(x => x.event === 'Departed').adt, `${today()}T08:00`)
})
await ok('shared branch job follows, transshipment makes a second job', async () => {
  const [a, b] = await col('company').find().sort({ _id: 1 }).toArray(), port = c => col('port').findOne({ code: c }), h = await create('house', { customer: org._id, transportMode: 'SEA', company: a._id, shipmentType: 'EXP', originPort: (await port('AEJEA'))._id, transPort: (await port('SGSIN'))._id, destinationPort: (await port('AUSYD'))._id }, ops)
  const s = idOf(await act('house', h, 'shareBranch', { company: link(b) })); await update('house', h._id, { hblNo: 'SHARED-1' }, ops); const o = await get('house', s); assert.deepEqual([o.hblNo, o.shipmentType, o.company.id], ['SHARED-1', 'IMP', b._id]); const on = await get('house', idOf(await act('house', h, 'onwardJob'))); assert.deepEqual([on.originPort.name, on.onwardFrom.id], [h.transPort.name, h._id])
})
await ok('loading plan fills containers and names what does not fit', async () => {
  const [type] = await col('containerType').find().sort({ _id: 1 }).toArray(), m = await create('master', { transportMode: 'SEA', containers: [{ number: 'TSTU1000019', type: link(type), count: 1 }] }, ops); await assert.rejects(act('master', m, 'planLoading'), /no package lines/)
  for (const volume of [4, 6]) await create('house', { customer: org._id, transportMode: 'SEA', master: link(m), packages: [{ count: 2, weight: 100, volume }] }, ops); assert.match((await act('master', m, 'planLoading')).message, /2 package lines planned/); assert.ok((await get('master', m._id)).packages.every(p => p.house && p.number === 'TSTU1000019'))
  await create('house', { customer: org._id, transportMode: 'SEA', master: link(m), packages: [{ count: 1, weight: 100, volume: 900 }] }, ops); assert.match((await act('master', m, 'planLoading')).message, /no room/)
})
await ok('exchange gain and withheld tax reports have the right sums', async () => {
  const g = (await report('unrealizedGainOrLoss', { from: '2020-01-01' })).rows; assert.ok(g.length); for (const r of g) near(Math.abs(r.gain), Math.abs(r.value - r.booked), r.ref); const t = (await report('tdsReport', { from: '2020-01-01' })).rows.find(r => r.base === 900); assert.deepEqual([t.tds, t.paid], [18, 882]); await balanced()
})
await ok('a customer who accepts or asks never becomes the sales agent', async () => {
  const c = await col('user').findOne({ role: 'Customer' }), q = await create('quote', { customer: c.org, transportMode: 'SEA', expiryDate: addDays(today(), 5), charges: [{ include: true, description: 'x', units: 1, sell: 10 }] }, c, { internal: true }); assert.equal(q.salesAgent, undefined); await update('quote', q._id, { state: 'Sent' }, admin, { internal: true }); await act('quote', q, 'accept', { signedBy: 'Alex' }, c); assert.equal((await get('quote', q._id)).state, 'Accepted')
  const o = await create('opportunity', { customer: c.org }, c, { internal: true }); assert.ok(!o.salesAgent)
})
await ok('vendor can keep the rate, requests can be cancelled', async () => {
  const v = await col('org').findOne({ partyTypes: 'Vendor' }), cm = await col('chargeMaster').findOne({ code: 'OFR' }), q = await create('quote', { customer: org._id, transportMode: 'SEA', charges: [{ include: true, charge: cm._id, units: 1 }] }, sales); await act('quote', q, 'rateRequest', { vendors: [link(v)] }, sales); const r = await col('rateRequest').findOne({ 'quote.id': q._id })
  await act('rateRequest', r, 'remindVendor', {}, sales); assert.equal((await get('rateRequest', r._id)).reminders, 1); await update('rateRequest', r._id, { charges: r.charges.map(c => ({ ...c, buy: 80, units: 1 })) }, sales); await act('rateRequest', r, 'submitRate', {}, sales); await act('rateRequest', r, 'renegotiateRate', {}, sales); await act('rateRequest', r, 'rejectRate', {}, sales); assert.equal((await get('rateRequest', r._id)).state, 'Renegotiate Rejected'); assert.equal((await get('quote', q._id)).state, 'Vendor Rate Renegotiate Submitted')
})
await ok('e-AWB, CASS, action centre, schedule, API description', async () => {
  const h = await create('house', { customer: org._id, transportMode: 'AIR' }, ops); await assert.rejects(act('house', h, 'checkAwb'), /HAWB number/); assert.ok((await report('cassExceptionsReport', { from: '2020-01-01' })).rows.some(r => r.result === 'Not found'))
  const a = await actionCentre(admin); assert.ok(a.lists.length > 20 && a.lists.some(l => l.count)); const r = await runSchedule(await col('reportSchedule').findOne()), f = await db.collection('files').findOne({ model: 'downloadReport', id: r._id }); assert.equal(Buffer.from(f.data.buffer).subarray(0, 5).toString(), '%PDF-')
  const text = JSON.stringify(openApi('http://x')); assert.ok(!/keyHash|"secret"|m\/user\b|m\/apiKey/.test(text)); assert.ok(text.length > 1e4); await balanced()
})
console.log(n, 'checks passed'); await db.dropDatabase(); await close(); process.exit()
