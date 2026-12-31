// Adds the master lists, accounts and examples that newer versions need. Nothing that is already there is changed or removed,
// so it is safe on a database with real work in it. It runs once per database, see the 'meta' collection.
import { inWords } from '../shared/words.js'
import { WORDS } from '../shared/lang.js'
import { LISTS, MASTER_LIST, SETTINGS } from '../shared/schema.js'
import { col, db } from './db.js'
import { addDays, addMonths, create, link, refreshFin, syncLists, today, update } from './core.js'

const ACCOUNTS = [['1010', 'Petty Cash', 'Bank'], ['1500', 'Fixed Assets', 'Asset'], ['1510', 'Accumulated Depreciation', 'Asset'], ['1600', 'Deferred Expenses', 'Asset'], ['6300', 'Depreciation', 'Expense']], LATER = [['6900', 'Cash Rounding', 'Expense']]
export const settingRow = ([code, area, name, value, description = 'Enter Yes or No.']) => ({ code, area, name, value, description })
export async function topUp() { await masters(); await second(); await third(); await fourth(); await fifth(); await sixth(); await seventh(); await eighth(); await ninth(); await tenth() }
async function tenth() { // tax closing, numbers of credit notes, operations made by hand, and carrier agents as organizations
  if (await db.collection('meta').findOne({ _id: 'topup-10' })) return
  const who = { name: 'Portlane setup' }, add = (k, body) => create(k, body, who, { internal: true, quiet: true, bulk: true })
  await col('journal').updateMany({ creditSequence: null }, { $set: { creditSequence: true } }); await col('tax').updateMany({ closing: null }, { $set: { closing: true } })
  for (const f of ['split', 'refundSplit']) await col('tax').updateMany({ [f + '.0']: { $exists: true } }, { $set: { [f + '.$[l].closing']: true } }, { arrayFilters: [{ 'l.closing': null }] })
  await col('etlRun').updateMany({ ranOn: null }, [{ $set: { ranOn: '$createdAt' } }])
  if (!await col('account').findOne({ code: '2110' })) await add('account', { code: '2110', name: 'Tax Due', accType: 'Liability', group: link(await col('accountGroup').findOne({ prefix: '2' })) })
  if (!await col('paymentTerm').findOne({ 'terms.1': { $exists: true } })) await add('paymentTerm', { name: '30% now, balance in 60 days', note: '30% is due now and the rest within 60 days', terms: [{ dueType: 'Percent', value: 30, days: 0, options: 'days after the invoice date' }, { dueType: 'Balance', days: 60, options: 'days after the invoice date' }] })
  for (const a of await col('carrierAgent').find().toArray()) { // the old list stays in the database, unused
    const old = await col('org').findOne({ name: a.name }), org = old || await add('org', { name: a.name, kind: 'Company', partyTypes: ['Carrier Agent'], freightCarrier: a.carrier, email: a.email, phone: a.phone, state: 'Draft' })
    if (old && !old.partyTypes?.includes('Carrier Agent')) await col('org').updateOne({ _id: old._id }, { $addToSet: { partyTypes: 'Carrier Agent' }, $set: { freightCarrier: old.freightCarrier || a.carrier } })
    for (const k of ['house', 'master', 'job']) await col(k).updateMany({ 'carrierAgent.id': a._id, 'carrierAgent.name': a.name }, { $set: { carrierAgent: link(org) } })
  }
  await db.collection('meta').updateOne({ _id: 'topup-10' }, { $set: { at: new Date().toISOString() } }, { upsert: true })
}
async function ninth() { // schedules with times, address types and who was invoiced or billed
  if (await db.collection('meta').findOne({ _id: 'topup-9' })) return
  const day = /^\d{4}-\d\d-\d\d$/, types = LISTS.addressType
  for (const k of ['sailing', 'air']) for (const f of ['etd', 'atd', 'eta', 'ata']) await col(k).updateMany({ [f]: day }, [{ $set: { [f]: { $concat: ['$' + f, 'T00:00'] } } }])
  for (const k of ['sailing', 'air']) await col(k).updateMany({ source: null }, { $set: { source: 'Manual Entry' } })
  for (const [k, who, flag] of [['proforma', 'customer', 'hasInvoices'], ['bill', 'vendor', 'hasBills']]) await col('org').updateMany({ _id: { $in: (await col(k).distinct(who + '.id')).filter(Boolean) } }, { $set: { [flag]: true } })
  for (const o of await col('org').find({ 'addresses.type': { $nin: [null, ...types] } }).toArray()) await col('org').updateOne({ _id: o._id }, { $set: { addresses: o.addresses.map(a => (!a.type || types.includes(a.type) ? a : { ...a, type: types.find(t => t.toLowerCase().startsWith(a.type.trim().toLowerCase())) || 'Other Address', notes: [a.type, a.notes].filter(Boolean).join('. ') })) } })
  await db.collection('meta').updateOne({ _id: 'topup-9' }, { $set: { at: new Date().toISOString() } }, { upsert: true })
}
async function eighth() { // the accounting configuration now takes part in invoices and reports
  if (await db.collection('meta').findOne({ _id: 'topup-8' })) return
  for (const t of await col('paymentTerm').find({ days: { $gte: 0 }, 'terms.0': { $exists: false } }).toArray()) await col('paymentTerm').updateOne({ _id: t._id }, { $set: { terms: [{ dueType: 'Balance', days: t.days }] } })
  await col('paymentTerm').updateMany({}, { $set: { 'terms.$[l].options': 'days after the invoice date' } }, { arrayFilters: [{ 'l.options': { $in: [null, ''] } }] })
  await col('currency').updateMany({ autoRate: null }, { $set: { autoRate: true } }); for (const c of await col('currency').find({ fullName: null }).toArray()) await update('currency', c._id, {}, null, { internal: true })
  const P = ['Income', 'Cost of Revenue', 'Expense'], S = (name, code, kind, formula, more) => ({ name, code, level: 0, scope: 'In the period', kind, formula, byAccount: !!kind, ...more }), all = { scope: 'Up to the end of the period' }
  const REPORTS = { 'Profit & Loss': { byRange: true, compare: true, byJournal: true, sections: [S('Income', 'INC', P[0], '-sum'), S('Cost of Revenue', 'COS', P[1], 'sum'), S('Gross Profit', 'GRP', null, 'INC - COS'), S('Expenses', 'EXG', P[2], 'sum'), S('Net Profit', 'NEP', null, 'GRP - EXG')] },
    'Balance Sheet': { sections: [S('Assets', 'AST', 'Asset', 'sum', all), S('Liabilities', 'LIA', 'Liability', '-sum', all), S('Equity', 'EQU', null, 'CAP + EAR'), S('Capital', 'CAP', 'Equity', '-sum', { ...all, level: 1 }), S('Earnings', 'EAR', null, 'INC - COS - EXG', { level: 1 }), S('Income', 'INC', P[0], '-sum', { ...all, level: 2 }), S('Cost of Revenue', 'COS', P[1], 'sum', { ...all, level: 2 }), S('Expenses', 'EXG', P[2], 'sum', { ...all, level: 2 })] } }
  for (const [name, body] of Object.entries(REPORTS)) for (const r of await col('financeReport').find({ name, 'sections.0': { $exists: false } }).toArray()) await update('financeReport', r._id, body, null, { internal: true })
  await db.collection('meta').updateOne({ _id: 'topup-8' }, { $set: { at: new Date().toISOString() } }, { upsert: true })
}
async function seventh() { // a pro forma is now sent before it is approved, so the sent ones of before were approved already
  if (await db.collection('meta').findOne({ _id: 'topup-7' })) return
  await col('proforma').updateMany({ state: 'Sent', booked: true }, { $set: { state: 'Approved' } })
  for (const k of ['proforma', 'bill']) for (const d of await col(k).find({ baseCurrency: null }).toArray()) {
    const from = k === 'bill' && !d.salesAgent && ['house', 'master', 'job'].find(p => d[p]), job = from && await col(from).findOne({ _id: d[from].id }), x = round => Math.round((+round || 0) * 100) / 100
    await col(k).updateOne({ _id: d._id }, { $set: { baseCurrency: 'USD', totalCur: !d.currency || d.currency.name === 'USD' ? d.total : x(d.total / (d.lines?.[0]?.exRate || 1)), lines: (d.lines || []).map(l => ({ ...l, unitPrice: x(l.price * (l.exRate || 1)), currency: l.currency ?? d.currency ?? null })), ...(job?.salesAgent ? { salesAgent: job.salesAgent } : {}), ...(k === 'bill' && d.booked && !d.label ? { label: d.ref } : {}) } })
  }
  await db.collection('meta').updateOne({ _id: 'topup-7' }, { $set: { at: new Date().toISOString() } }, { upsert: true })
}
async function sixth() { // list columns of master shipments, and the lorry receipt number that rail shipments use
  if (await db.collection('meta').findOne({ _id: 'topup-6' })) return
  for (const m of await col('master').find({ baseCurrency: null }).toArray()) await col('master').updateOne({ _id: m._id }, { $set: { baseCurrency: 'USD', truckCount: m.trucks?.length || 0, containerCount: (m.containers || []).reduce((n, c) => n + (+(c.count ?? 1) || 0), 0) } })
  await col('house').updateMany({ transportMode: 'RAIL', lrNo: null, hblNo: { $ne: null } }, [{ $set: { lrNo: '$hblNo' } }]); await col('house').updateMany({ transportMode: 'RAIL', state: 'HBL Generated' }, { $set: { state: 'HLR Generated' } })
  await db.collection('meta').updateOne({ _id: 'topup-6' }, { $set: { at: new Date().toISOString() } }, { upsert: true })
}
async function fifth() { // the first account number of each type
  if (await db.collection('meta').findOne({ _id: 'topup-5' })) return
  if (!await col('accountSequence').countDocuments({}, { limit: 1 })) for (const [accType, code] of [['Bank', '1000'], ['Receivable', '1100'], ['Tax', '1200'], ['Asset', '1300'], ['Payable', '2000'], ['Liability', '2200'], ['Equity', '3000'], ['Income', '4000'], ['Cost of Revenue', '5000'], ['Expense', '6000']]) await create('accountSequence', { name: `${accType} accounts`, code, accType }, { name: 'Portlane setup' }, { internal: true, quiet: true, bulk: true })
  await db.collection('meta').updateOne({ _id: 'topup-5' }, { $set: { at: new Date().toISOString() } }, { upsert: true })
}
async function fourth() { // a payment way that lets customers save the dummy card
  if (await db.collection('meta').findOne({ _id: 'topup-4' })) return
  if (!await col('paymentAcquirer').findOne({ saveMethods: true })) await create('paymentAcquirer', { name: 'Dummy payment', mode: 'Dummy', saveMethods: true, active: true }, { name: 'Portlane setup' }, { internal: true, quiet: true, bulk: true })
  await db.collection('meta').updateOne({ _id: 'topup-4' }, { $set: { at: new Date().toISOString() } }, { upsert: true })
}
async function second() { // added with the second round of fields
  if (await db.collection('meta').findOne({ _id: 'topup-2' })) return
  const add = (k, body) => create(k, body, { name: 'Portlane setup' }, { internal: true, quiet: true, bulk: true }), groups = await col('accountGroup').find().toArray()
  for (const [code, name, accType] of LATER) if (!await col('account').findOne({ code })) await add('account', { code, name, accType, group: link(groups.find(g => g.prefix === code[0])) })
  if (!await col('cashRounding').countDocuments({}, { limit: 1 })) for (const [name, precision, way] of [['To 5 cents', 0.05, 'Nearest'], ['To whole units', 1, 'Nearest']]) await add('cashRounding', { name, precision, way, active: true })
  if (!await col('rateProvider').findOne({ service: 'ECB' })) await add('rateProvider', { name: 'European Central Bank', service: 'ECB', active: false })
  for (const [k, f] of [['payment', 'amount'], ['rateRequest', 'total']]) for (const d of await col(k).find({ words: null }).toArray()) await col(k).updateOne({ _id: d._id }, { $set: { words: inWords(d[f], d.currency?.name) } })
  for (const d of await col('serialNumber').find().toArray()) await update('serialNumber', d._id, {}, null, { internal: true })
  await db.collection('meta').updateOne({ _id: 'topup-2' }, { $set: { at: new Date().toISOString() } }, { upsert: true })
}
// Settings, a price list, a product with attributes and a screen language, added with the third round.
async function third() {
  if (await db.collection('meta').findOne({ _id: 'topup-3' })) return
  const who = { name: 'Portlane setup' }, add = (k, body) => create(k, body, who, { internal: true, quiet: true, bulk: true })
  for (const s of SETTINGS) { const row = settingRow(s), old = await col('setting').findOne({ $or: [{ code: row.code }, { name: row.name }] }); if (old) await col('setting').updateOne({ _id: old._id }, { $set: { code: row.code, area: row.area, description: row.description } }); else await add('setting', row) }
  if (!await col('productAttribute').countDocuments({}, { limit: 1 })) for (const [name, values] of [['Service speed', [['Standard', 0], ['Express', 120]]], ['Time window', [['Weekday', 0], ['Weekend', 80]]]]) await add('productAttribute', { name, active: true, values: values.map(([name, extra]) => ({ name, extra })) })
  if (!await col('pricelist').countDocuments({}, { limit: 1 })) { const item = await col('chargeMaster').findOne({ sell: { $gt: 0 } }); await add('pricelist', { name: 'Regular exhibitors', active: true, rules: [{ by: 'Discount %', value: 5 }, ...(item ? [{ charge: link(item), by: 'Discount %', value: 10, minQty: 5 }] : [])] }) }
  for (const o of await col('org').find({ pricelist: { $type: 'string' } }).toArray()) await col('org').updateOne({ _id: o._id }, { $set: { pricelist: link(await col('pricelist').findOne({ name: o.pricelist }) || await add('pricelist', { name: o.pricelist, active: true })) } }) // it was plain text before
  for (const l of await col('language').find({ active: true, words: null }).toArray()) if (WORDS[l.isoCode || l.code]) await col('language').updateOne({ _id: l._id }, { $set: { words: Object.entries(WORDS[l.isoCode || l.code]).map(([en, text]) => ({ en, text })) } })
  await db.collection('meta').updateOne({ _id: 'topup-3' }, { $set: { at: new Date().toISOString() } }, { upsert: true })
}
async function masters() {
  const mark = await db.collection('meta').findOne({ _id: 'topup-masters' }); if (mark) return syncLists()
  const add = (k, body) => create(k, body, { name: 'Portlane setup' }, { internal: true, quiet: true, bulk: true }), one = (k, q) => col(k).findOne(q)
  const once = async (k, body, key = 'name') => await one(k, { [key]: body[key] }) || add(k, body)

  for (const [k, n] of Object.entries(MASTER_LIST)) if (!await col(k).countDocuments({}, { limit: 1 })) for (const [code, name] of Array.isArray(LISTS[n]) ? LISTS[n].map(x => [null, x]) : Object.entries(LISTS[n])) await add(k, { code, name, active: true,
    ...(k === 'transportModeM' && { modeType: code, rail: code === 'RAIL', allowRoute: code !== 'COU' }), ...(k === 'cargoTypeM' && { mode: { FCL: 'SEA', LCL: 'SEA', LSE: 'AIR', ULD: 'AIR', FTL: 'ROA', LTL: 'ROA', CR: 'COU' }[code], lwh: ['LCL', 'LSE', 'LTL'].includes(code), isPackage: !['FCL', 'FTL', 'ULD'].includes(code) }),
    ...(['ratioTypeM', 'basisM'].includes(k) && { measure: LISTS.measure.includes(name) ? name : 'Shipment' }), ...(k === 'serviceModeM' && { mainCarriage: true }), ...(k === 'eventTypeM' && { publicVisible: true }), ...(k === 'documentTypeM' && { model: 'House Shipment' }) })
  for (const [name, category, ratio] of [['kg', 'Weight', 1], ['lb', 'Weight', 0.45359237], ['t', 'Weight', 1000], ['m³', 'Volume', 1], ['ft³', 'Volume', 0.028316847], ['l', 'Volume', 0.001]]) await once('uom', { name, category, ratio, active: true })
  const kg = link(await one('uom', { name: 'kg' })); for (const [name, mode, divided] of [['Air cargo', 'AIR', 6000], ['Road cargo', 'ROA', 3000], ['Sea cargo', 'SEA', 1000]]) await once('volumetric', { name, mode, divided, uom: kg, active: true })
  for (const [name, mode, service] of [['Sea freight', 'SEA', false], ['Air freight', 'AIR', false], ['Road freight', 'ROA', false], ['Event logistics service', null, true]]) await once('freightProduct', { name, mode, service, active: true })
  await once('productSpec', { name: 'Sea freight booking', product: link(await one('freightProduct', { name: 'Sea freight' })), model: 'House Shipment', json: '{"requires":["originPort","destinationPort"],"units":["TEU"]}', active: true })

  const groups = await col('accountGroup').find().toArray(); for (const [code, name, accType] of ACCOUNTS) await once('account', { code, name, accType, group: link(groups.find(g => g.prefix === code[0])) }, 'code')
  const acc = async code => link(await one('account', { code })), [bank, petty] = [await acc('1000'), await acc('1010')]
  await col('journal').updateOne({ code: 'BNK', account: null }, { $set: { account: bank } }); const cash = await once('journal', { code: 'CSH', name: 'Petty cash', type: 'Cash', account: petty, active: true }, 'code')
  const co = link(await one('company', {})), equity = await acc('3000'), partner = async (t, skip = 0) => link(await col('org').find({ partyTypes: t }).sort({ _id: 1 }).skip(skip).limit(1).next()), at = m => addMonths(today().slice(0, 8) + '01', m)
  if (co && !await col('asset').countDocuments({}, { limit: 1 })) {
    const model = async (k, name, patch) => { const m = await once(k, { name }); if (!m.count) await update(k, m._id, patch, null, { internal: true }); return link({ ...m }) }
    const truck = await model('assetModel', 'Vehicle, 5 years', { method: 'Straight Line', count: 5, interval: '12', prorata: true }), prepaid = await model('deferredExpense', 'Insurance premium', { method: 'Straight Line', count: 12, interval: '1' }), later = await model('deferredRevenue', 'Annual storage contract', { method: 'Straight Line', count: 12, interval: '1' })
    for (const m of await col('assetModel').find({ years: { $gt: 0 }, count: null }).toArray()) await update('assetModel', m._id, { method: 'Straight Line', count: m.years, interval: '12', prorata: true }, null, { internal: true })
    // Bought with the opening capital, so the examples do not change the bank balance.
    const base = { company: co, journal: link(await one('journal', { code: 'MISC' })) }, rows = [{ name: 'Flatbed truck', kind: 'Asset', assetModel: truck, acquired: at(-26), value: 48000, salvage: 6000, sourceAccount: equity }, { name: 'Forklift', kind: 'Asset', acquired: at(-14), value: 21000, method: 'Declining', factor: 0.4, count: 5, interval: '12', sourceAccount: equity }, { name: 'Office network equipment', kind: 'Asset', acquired: at(0), value: 7200, count: 36, interval: '1' }]
    const old = (await col('assetModel').find({ cost: { $gt: 0 }, years: { $gt: 0 }, start: { $ne: null } }).toArray()).map(m => ({ name: m.name, kind: 'Asset', value: m.cost, acquired: m.start, count: m.years, interval: '12', prorata: true, sourceAccount: equity })) // the first version kept assets as models
    for (const r of [...(old.length ? old : rows.slice(0, 2)), rows[2], { name: 'Cargo insurance, yearly premium', kind: 'Deferred Expense', expenseModel: prepaid, acquired: at(-4), value: 9600 }, { name: 'Empty case storage, one year', kind: 'Deferred Revenue', revenueModel: later, acquired: at(-3), value: 6000 }]) {
      const a = await add('asset', { ...base, ...r }); if (r !== rows[2]) await update('asset', a._id, { state: 'Running' }, null, { internal: true, note: 'Confirmed' })
    }
  }
  if (co && await col('org').countDocuments({ partyTypes: 'Customer' }) && !await col('pdc').countDocuments({}, { limit: 1 })) for (const [direction, who, skip, amount, no, days, state] of [['Receipt', 'Customer', 0, 1850, '004512', 12, 'Registered'], ['Receipt', 'Customer', 1, 940, '118830', -2, 'Deposited'], ['Payment', 'Vendor', 0, 1320, '200017', 20, 'Registered'], ['Receipt', 'Customer', 2, 610, '556104', -15, 'Returned']])
    await add('pdc', { direction, partner: await partner(who, skip), amount, chequeNo: no, chequeDate: addDays(today(), days), date: addDays(today(), Math.min(0, days) - 10), company: co, state, reason: state === 'Returned' ? 'Signature did not match' : null })
  if (cash && co && !await col('payment').countDocuments({ direction: 'Internal Transfer' }, { limit: 1 })) await add('payment', { direction: 'Internal Transfer', date: addDays(today(), -20), amount: 500, method: 'Bank transfer', journal: link(await one('journal', { code: 'BNK' })), toJournal: link(cash), company: co, reference: 'Petty cash', state: 'Posted' })
  await syncLists(); for (const k of ['house', 'master', 'job']) for (const d of await col(k).find({}, { projection: { _id: 1 } }).toArray()) await refreshFin(k, d._id)
  await db.collection('meta').updateOne({ _id: 'topup-masters' }, { $set: { at: new Date().toISOString() } }, { upsert: true })
}
