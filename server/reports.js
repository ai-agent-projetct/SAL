import { col, db } from './db.js'
import { MODELS, REPORT_LABELS, REPORT_PARAMS, SAVED_REPORTS, WORKLISTS, listEntries, listLabel } from '../shared/schema.js'
import { Fail, addDays, buildQuery, few, num, payParts, round, sectionValues, setting, today } from './core.js'

const all = (k, where = {}) => col(k).find(where).sort({ _id: 1 }).toArray()
const sum = (a, f) => round(a.reduce((s, x) => s + num(f(x)), 0))
const between = (p, field = 'date') => ({ [field]: { $gte: p.from, $lte: p.to } })
const live = { state: { $ne: 'Cancelled' } }
const C = (key, label, type = 'text') => ({ key, label, type })
const M = (key, label) => C(key, label, 'money'), N = (key, label) => C(key, label, 'num')
const nm = v => v?.name || 'Not set'
const at = (k, d) => `m/${k}/${d._id}`
const lane = h => `${nm(h.originPort)} → ${nm(h.destinationPort)}`
const line = h => h.shippingLine || h.airline
const own = c => (few(c) ? { 'company.id': { $in: [...few(c), null] } } : {})
// The report's own filters as a query. A filter on something a document does not have, such as transport mode on a service job, leaves that document out.
const PLAIN = ['transportMode', 'shipmentType', 'cargoType', 'state'], LINK = ['customer', 'shipper', 'vendor', 'salesAgent', 'origin', 'destination', 'quote', 'master', 'house', 'job', 'agent', 'airline', 'warehouse']
function narrow(k, f = {}) {
  const w = {}
  for (const [key, v] of Object.entries(f)) {
    if (v === undefined) continue
    if (key === k) w._id = v
    else if (key === 'carrier') w.$or = [{ 'shippingLine.id': v }, { 'airline.id': v }]
    else if (key === 'charge' && k === 'proforma') w['lines.charge.id'] = v
    else if (key === 'jobs' && k === 'quote') { if (v !== 'Shipments and service jobs') w.quoteFor = v === 'Service jobs only' ? 'Service Job' : 'Shipment' }
    else if (PLAIN.includes(key)) w[key] = v
    else if (LINK.includes(key)) w[key + '.id'] = v
  }
  return w
}
const inPeriod = async (k, p, extra = live) => all(k, { ...between(p), ...extra, ...own(p.company), ...narrow(k, p.f) })
const shipOf = c => (c.house ? 'house' + c.house.id : 'job' + c.job?.id)
const ships = async p => {
  const want = p.f?.jobs, get = async (k, no) => (want === no ? [] : (await inPeriod(k, p)).map(d => ({ ...d, k })))
  const ds = [...await get('house', 'Service jobs only'), ...await get('job', 'Shipments only')]
  if (!p.f?.charge) return ds
  const by = Map.groupBy(await all('charge', { 'charge.id': p.f.charge }), shipOf) // amounts of that one charge
  return ds.filter(d => by.has(d.k + d._id)).map(d => { const cs = by.get(d.k + d._id), f = (kind, on) => sum(cs.filter(c => c.kind === kind && (!on || c[on])), c => c.amount); return { ...d, fin: { estRev: f('revenue'), estCost: f('cost'), actRev: f('revenue', 'proforma'), actCost: f('cost', 'bill') } } })
}
const sg = d => (/Note$/.test(d.moveType) ? -1 : 1) // credit and debit notes count against the original
const pct = (a, b) => (b ? round(a / b * 100) : 0)
const FIN = [M('estRev', 'Est. revenue'), M('estCost', 'Est. cost'), M('estMargin', 'Est. margin'), M('actRev', 'Invoiced'), M('actCost', 'Billed'), M('actMargin', 'Actual margin')]
const fin = ds => { const f = k => sum(ds, d => d.fin?.[k]); const r = { estRev: f('estRev'), estCost: f('estCost'), actRev: f('actRev'), actCost: f('actCost') }; return { ...r, estMargin: round(r.estRev - r.estCost), actMargin: round(r.actRev - r.actCost) } }
const teu = ds => sum(ds, d => d.teu)
// Groups as head rows that unfold to their lines; the Report Type filter keeps only the heads, or opens them all.
const unfold = (gs, total, line) => gs.flatMap(({ name, g }) => [{ label: name, head: true, shut: true, ...total(g) }, ...g.map(x => ({ level: 1, ...line(x) }))])
const inGroups = (ds, key) => [...Map.groupBy(ds, key)].map(([name, g]) => ({ name, g }))
const group = (ds, key, make) => [...Map.groupBy(ds, key)].map(([name, g]) => ({ name, ...make(g) }))
const desc = k => (a, b) => b[k] - a[k]

const shipBy = (label, key, extra = [], make = () => ({})) => async p => ({
  cols: [C('name', label), N('count', 'Shipments'), N('teu', 'TEU'), ...extra, ...FIN],
  rows: group(await ships(p), key, g => ({ count: g.length, teu: teu(g), ...make(g), ...fin(g) })).sort(desc('estRev')),
})
const shipFold = (label, key) => async p => {
  const total = g => ({ count: g.length, teu: teu(g), ...fin(g) }), gs = inGroups(await ships(p), key).sort((a, b) => fin(b.g).estRev - fin(a.g).estRev)
  return { cols: [C('label', label), C('date', 'Date', 'date'), C('customer', 'Customer'), N('count', 'Shipments'), N('teu', 'TEU'), ...FIN], rows: unfold(gs, total, d => ({ label: d.ref, date: d.date, customer: nm(d.customer), ...total([d]), open: at(d.k, d) })) }
}
const VOL = [N('weight', 'Gross weight (kg)'), N('volume', 'Volume (m³)')], vol = g => ({ weight: sum(g, d => d.grossWeight), volume: sum(g, d => d.volume) })
const profitRows = p => ships(p).then(ds => ({ cols: [C('ref', 'Shipment'), C('date', 'Date', 'date'), C('customer', 'Customer'), C('mode', 'Mode'), C('lane', 'Trade lane'), N('teu', 'TEU'), ...FIN, N('marginPct', 'Margin %'), C('state', 'Status')], rows: ds.map(d => { const f = fin([d]); return { ref: d.ref, date: d.date, customer: nm(d.customer), mode: listLabel('mode', d.transportMode) || 'Service job', lane: lane(d), teu: d.teu, ...f, marginPct: pct(f.estMargin, f.estRev), state: d.state, open: at(d.k, d) } }) }))

async function agentTotals(p) { const [q, h] = await Promise.all([inPeriod('quote', p, {}), ships({ ...p, f: { ...p.f, state: undefined } })]); return { cols: [C('name', 'Sales agent'), N('quotes', 'Quotes'), N('won', 'Accepted'), N('rate', 'Win %'), N('ships', 'Shipments'), N('teu', 'TEU'), M('revenue', 'Est. revenue'), M('margin', 'Est. margin')], rows: [...new Set([...q, ...h].map(d => nm(d.salesAgent)))].map(name => { const a = q.filter(d => nm(d.salesAgent) === name), s = h.filter(d => nm(d.salesAgent) === name), won = a.filter(d => d.state === 'Accepted').length, f = fin(s); return { name, quotes: a.length, won, rate: pct(won, a.length), ships: s.length, teu: teu(s), revenue: f.estRev, margin: f.estMargin } }).sort(desc('revenue')), noTotalOf: ['rate'] } }

// ---------- targets ----------
// What an agent reached in each month (or in one longer range), limited to the target's own mode, type and company.
export async function targetActual(t, months, range = m => [m, m + '-31']) {
  const span = [range(months[0])[0], range(months.at(-1))[1]], f = { ...(t.agent ? { salesAgent: t.agent.id } : {}), ...Object.fromEntries(['transportMode', 'shipmentType', 'cargoType'].filter(k => t[k]).map(k => [k, t[k]])) }
  const p = { from: t.from > span[0] ? t.from : span[0], to: t.to && t.to < span[1] ? t.to : span[1], company: t.company?.id, f }, [h, q] = await Promise.all([ships(p), inPeriod('quote', p, {})])
  return months.map(m => { const [a, b] = range(m), on = d => d.date >= a && d.date <= b, g = h.filter(on), r = fin(g); return { teu: teu(g), ...vol(g), revenue: r.estRev, margin: r.estMargin, quotes: q.filter(on).length } })
}

// ---------- accounting: the journal is derived from approved invoices, posted bills, payments and journal entries ----------
const ACC = {
  bank: ['1000', 'Bank', 'Asset'], ar: ['1100', 'Accounts Receivable', 'Asset'], taxIn: ['1200', 'Input Tax', 'Asset'], wip: ['1300', 'Work In Progress', 'Asset'], branchIn: ['1400', 'Inter-branch Receivable', 'Asset'], fixed: ['1500', 'Fixed Assets', 'Asset'], worn: ['1510', 'Accumulated Depreciation', 'Asset'], prepaid: ['1600', 'Deferred Expenses', 'Asset'],
  ap: ['2000', 'Accounts Payable', 'Liability'], taxOut: ['2100', 'Output Tax', 'Liability'], deferred: ['2200', 'Deferred Revenue', 'Liability'], tds: ['2300', 'TDS Payable', 'Liability'], branchOut: ['2400', 'Inter-branch Payable', 'Liability'], equity: ['3000', 'Equity', 'Equity'],
  rev: ['4000', 'Freight Revenue', 'Income'], cost: ['5000', 'Freight Cost', 'Cost of Revenue'], expense: ['6000', 'Operating Expenses', 'Expense'], wear: ['6300', 'Depreciation', 'Expense'], cents: ['6900', 'Cash Rounding', 'Expense'], fx: ['7000', 'Exchange Gain or Loss', 'Income'],
}
export const FIXED = new Map(Object.values(ACC).map(a => [a[0], a])), KINDS = { Bank: 'Asset', Receivable: 'Asset', Payable: 'Liability', Tax: 'Liability' }
// The fixed accounts above plus every other account in the chart, as [code, name, type].
const chart = async () => { const docs = await all('account'); return { byId: new Map(docs.map(a => [a._id, FIXED.get(a.code) || [a.code || `A${a._id}`, a.name, KINDS[a.accType] || a.accType || 'Expense']])), group: new Map(docs.map(a => [a.code, a.group?.id])), cash: new Set(docs.filter(a => a.accType === 'Bank').map(a => a._id)) } }
// How the tax of a line is shared out: { account: a reference or nothing for the usual tax account, amount, grid, closing }.
function taxShares(l, t, note) {
  const parts = (note && t?.refundSplit?.length ? t.refundSplit : t?.split) || []; let left = num(l.taxAmt)
  if (!parts.length) return [{ account: note && t?.refundAccount || t?.account, amount: left, grid: t?.taxGrid, closing: t?.closing !== false }]
  return parts.map((p, i) => { const amount = i === parts.length - 1 ? left : round(l.taxAmt * p.percent / 100); left = round(left - amount); return { account: p.account, amount, grid: p.grid || t.taxGrid, closing: p.closing !== false } })
}
// The balance (debit less credit) of each tax account in a period, for the taxes that take part in the closing entry.
export async function taxToClose(from, to, company) {
  const taxes = new Map((await all('tax')).map(t => [t._id, t])), { byId } = await chart(), out = new Map()
  for (const [k, usual] of [['proforma', 'taxOut'], ['bill', 'taxIn']]) for (const d of await all(k, { booked: true, date: { $gte: from, $lte: to }, ...own(company) })) for (const l of d.lines || []) for (const x of taxShares(l, taxes.get(l.tax?.id), sg(d) < 0)) {
    if (!x.closing || !x.amount) continue
    const code = (byId.get(x.account?.id) || ACC[usual])[0]; out.set(code, round((out.get(code) || 0) - (k === 'bill' ? -1 : 1) * sg(d) * x.amount))
  }
  return [...out].filter(x => x[1])
}
export async function journal(to = '9999', company) {
  const cs = few(company), until = { date: { $lte: to }, ...own(cs) }
  const [assets, banks, moved, pf, bl, pays, entries, branches, { byId, cash }, wip, taxes] = await Promise.all([all('asset', { state: { $in: ['Running', 'Closed'] }, ...own(company) }), all('journal'), all('payment', { state: 'Posted', journal: { $ne: null } }), all('proforma', { booked: true, ...until }), all('bill', { booked: true, ...until }), all('payment', { state: 'Posted', ...until }), all('journalEntry', { state: 'Posted', ...until }), cs ? all('interBranch', { state: { $in: ['Confirmed', 'Settled'] }, date: { $lte: to }, $or: [{ 'from.id': { $in: cs } }, { 'to.id': { $in: cs } }] }) : [], chart(), setting('wipAccounting'), all('tax')])
  // Where a line is booked: the account of its product category, else the fixed one, then what the fiscal position puts in its place.
  // ponytail: worked out on every read like the rest of the journal, so changing a category account also moves past entries; store the account on the line if history must stay
  const [items, cats, positions, tags] = (await Promise.all(['chargeMaster', 'productCategory', 'fiscalPosition', 'analyticTag'].map(k => all(k)))).map(ds => new Map(ds.map(d => [d._id, d])))
  const homeOf = (d, l, k, main) => { const cat = cats.get(items.get(l.charge?.id)?.category?.id), acc = byId.get(cat?.[k === 'bill' ? 'expense' : 'income']?.id) || ACC[main], swap = positions.get(d.fiscalPosition?.id)?.accountMap?.find(m => byId.get(m.from?.id)?.[0] === acc[0]); return byId.get(swap?.to?.id) || acc }
  // An analytic tag with a distribution shares the amount between its analytic accounts; what the shares leave has none.
  const sharesOf = l => { const tag = (l.analyticTags || []).map(t => tags.get(t.id)).find(t => t?.distribution && t.shares?.length); return tag ? tag.shares.map(s => [s.account?.id, num(s.share) / 100]) : [[l.analytic?.id, 1]] }
  const closed = new Map(); if (wip === 'Yes') for (const k of ['house', 'master', 'job']) for (const d of await col(k).find({}, { projection: { closedOn: 1 } }).toArray()) closed.set(k + d._id, d.closedOn || '9999')
  // Money goes to the account of the bank or cash journal; without one, to the main bank account.
  const cashCodes = new Set(['1000', ...[...cash].map(id => byId.get(id)[0])]), purse = new Map(banks.filter(b => cash.has(b.account?.id)).map(b => [b._id, byId.get(b.account.id)])), bankOf = j => purse.get(j?.id) || 'bank', paidWith = new Map(moved.map(p => [p._id, p.journal]))
  const out = []
  const post = (d, k, date, acc, amount, label, partner, more) => { const [code, account, type] = Array.isArray(acc) ? acc : ACC[acc]; if (amount) out.push({ k, doc: d, cash: cashCodes.has(code), date, code, account, type, partner: nm(partner), partnerId: partner?.id, ref: d.ref, label, debit: amount > 0 ? amount : 0, credit: amount < 0 ? -amount : 0, open: at(k, d), ...more }) }
  const entry = (d, k, partner, s, own, main, tax, hold, flow) => { // s = +1 when we are owed, -1 when we owe
    const job = ['house', 'master', 'job'].find(j => d[j]), shut = job && closed.get(job + d[job].id), held = shut && shut > d.date // with WIP accounting, open jobs wait on the balance sheet
    post(d, k, d.date, own, s * d.total, d.ref, partner)
    for (const l of d.lines || []) { const label = l.charge?.name || l.description || 'Other', home = homeOf(d, l, k, main); let left = round(l.subtotal); const parts = sharesOf(l).map(([analytic, f]) => { const x = f === 1 ? left : round(l.subtotal * f); left = round(left - x); return [analytic, x] }); if (left) parts.push([undefined, left]); for (const [analytic, x] of parts) { const more = { analytic }; post(d, k, d.date, held ? hold : home, -s * x, label, partner, more); if (held && shut <= to) { post(d, k, shut, hold, s * x, `${label}, job closed`, partner, more); post(d, k, shut, home, -s * x, label, partner, more) } } }
    const apart = new Map(), aside = (ref, x) => { const acc = byId.get(ref?.id); if (acc && x) apart.set(acc, round((apart.get(acc) || 0) + x)) }
    for (const l of d.lines || []) for (const x of taxShares(l, taxes.find(t => t._id === l.tax?.id), /Note$/.test(d.moveType))) aside(x.account, x.amount) // taxes with an account of their own
    for (const [acc, x] of apart) post(d, k, d.date, acc, -s * x, 'Tax', partner)
    post(d, k, d.date, tax, -s * round(d.taxTotal - sum([...apart.values()], x => x)), 'Tax', partner); post(d, k, d.date, 'cents', -s * num(d.rounded), 'Rounding', partner)
    if (num(d.tdsTotal)) { post(d, k, d.date, own, -s * d.tdsTotal, 'TDS withheld', partner); post(d, k, d.date, 'tds', s * d.tdsTotal, 'TDS withheld', partner) }
    for (const p of d.payments || []) if (p.date <= to) { post(d, k, p.date, bankOf(paidWith.get(p.meta)), s * p.amount, 'Payment', partner, { flow, via: paidWith.get(p.meta)?.name }); post(d, k, p.date, own, -s * p.amount, 'Payment', partner, { via: paidWith.get(p.meta)?.name }) }
  }
  for (const d of pf) entry(d, 'proforma', d.customer, sg(d), 'ar', 'rev', 'taxOut', 'deferred', 'Customers')
  for (const d of bl) entry(d, 'bill', d.vendor, d.moveType === 'Debit Note' ? 1 : -1, 'ap', 'cost', 'taxIn', 'wip', 'Vendors')
  for (const d of pays) { // what is paid on a document is posted with that document
    if (d.direction === 'Internal Transfer') { for (const [j, s] of [[d.journal, -1], [d.toJournal, 1]]) post(d, 'payment', d.date, bankOf(j), s * num(d.amount), `Transfer ${s < 0 ? 'to ' + d.toJournal?.name : 'from ' + d.journal?.name}`, null, { flow: 'Transfers' }); continue }
    const s = d.direction === 'Receipt' ? 1 : -1, acc = d.account && byId.get(d.account.id), rest = acc || d.refundOf ? num(d.amount) : round(num(d.unallocated) + num(d.refunded)); if (!rest) continue
    const customer = (s > 0) !== !!d.refundOf // a refund goes back through the account the money came in on
    post(d, 'payment', d.date, bankOf(d.journal), s * rest, 'Payment', d.partner, { flow: acc ? acc[1] : customer ? 'Customers' : 'Vendors' }); post(d, 'payment', d.date, acc || (customer ? 'ar' : 'ap'), -s * rest, acc ? d.reference || d.notes || acc[1] : d.refundOf ? `Refund of ${d.refundOf.name}` : 'Not allocated', d.partner)
  }
  for (const a of assets) { // the value moves to the balance sheet, then line by line to profit and loss
    const d = { ...a, ref: a.name }, s = a.kind === 'Deferred Revenue' ? -1 : 1, acc = f => byId.get(a[f]?.id), more = { flow: 'Assets and deferrals' }; if (['assetAccount', 'depreciationAccount', 'expenseAccount', 'sourceAccount'].some(f => !acc(f))) continue
    if (a.acquired <= to) { post(d, 'asset', a.acquired, acc('assetAccount'), s * a.value, a.name, null, more); post(d, 'asset', a.acquired, acc('sourceAccount'), -s * a.value, a.name, null, more) }
    for (const l of a.schedule || []) if (l.date <= to && l.date <= today()) { post(d, 'asset', l.date, acc('expenseAccount'), s * l.amount, a.name, null, more); post(d, 'asset', l.date, acc('depreciationAccount'), -s * l.amount, a.name, null, more) }
  }
  for (const d of entries) for (const l of d.lines || []) { const acc = byId.get(l.account?.id); if (!acc) continue; const a = round(num(l.debit) - num(l.credit)), more = { analytic: l.analytic?.id, flow: 'Journal entries' }, label = l.description || d.name || d.ref; post(d, 'journalEntry', d.date, acc, a, label, l.partner, more); if (d.reverseOn && d.reverseOn <= to) post(d, 'journalEntry', d.reverseOn, acc, -a, `${label}, reversed`, l.partner, more) }
  for (const d of branches) { // seen from outside only: between chosen companies these cancel out
    if (cs.includes(d.from.id) && cs.includes(d.to.id)) continue
    const mine = cs.includes(d.from.id), [own, main, s, other] = mine ? ['branchIn', 'rev', 1, d.to] : ['branchOut', 'cost', -1, d.from], label = d.name || 'Inter-branch'
    post(d, 'interBranch', d.date, own, s * d.amount, label, { name: other.name }); post(d, 'interBranch', d.date, main, -s * d.amount, label, { name: other.name }); if (d.settledOn && d.settledOn <= to) { post(d, 'interBranch', d.settledOn, 'bank', s * d.amount, 'Settled', { name: other.name }, { flow: 'Branches' }); post(d, 'interBranch', d.settledOn, own, -s * d.amount, 'Settled', { name: other.name }) }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date))
}
// Whether a ledger line belongs to one of the journals set up under Configuration.
const inJournal = (e, j) => (j.type === 'Sales' ? e.k === 'proforma' && !e.via : j.type === 'Purchase' ? e.k === 'bill' && !e.via && (!e.doc.journal || e.doc.journal.id === j._id) : e.via === j.name || (!['proforma', 'bill'].includes(e.k) && e.doc.journal?.id === j._id))
// The ledger as a report shows it: a journal group leaves out its excluded journals.
async function ledger(p) {
  const es = await journal(p.to, p.company), g = p.f.journalGroup && await col('journalGroup').findOne({ _id: p.f.journalGroup }); if (!g?.excluded?.length) return es
  const out = await all('journal', { _id: { $in: g.excluded.map(j => j.id) } }); return es.filter(e => !out.some(j => inJournal(e, j)))
}
// The manual analytic items plus the income and costs booked on one analytic account up to today.
export const analyticBalance = async id => round(sum(await all('analyticItem', { 'account.id': id }), x => x.amount) - net((await journal(today())).filter(e => e.analytic === id && ['Income', 'Expense', 'Cost of Revenue'].includes(e.type))))
// The journal lines of one document, for its Journal Items tab.
export const entriesOf = async (k, id) => (await journal()).filter(e => e.open === at(k, { _id: id })).map(({ date, code, account, partner, label, debit, credit }) => ({ date, account: `${code} ${account}`, partner, label, debit, credit }))
const yearBefore = d => `${+d.slice(0, 4) - 1}${d.slice(4).replace('-02-29', '-02-28')}`
const net = es => sum(es, e => e.debit - e.credit)
const pick = (es, p) => es.filter(e => e.date >= p.from && e.date <= p.to && (!p.partner || e.partnerId === p.partner) && (!p.f.analytic || e.analytic === p.f.analytic))
// The accounts to show: the fixed ones and any other with entries, limited by the report's filters.
const accounts = async (p, es) => { const used = new Map([...FIXED, ...es.map(e => [e.code, [e.code, e.account, e.type]])]), { group } = p.f.accountGroup ? await chart() : {}; return [...used.values()].filter(a => (!p.f.account || a[0] === p.f.account) && (!group || group.get(a[0]) === p.f.accountGroup)).sort((a, b) => a[0].localeCompare(b[0])) }
// What a ledger line shows of the document behind it. ponytail: the rate of the first line stands for the whole document, as in totalCur
const abroad = e => (['proforma', 'bill'].includes(e.k) && e.doc.currency && e.doc.currency.name !== 'USD' ? num(e.doc.lines?.[0]?.exRate) || 1 : 0), inCur = (e, a) => round(a / (abroad(e) || 1)), curOf = e => (abroad(e) ? e.doc.currency.name : 'USD')
const settled = ({ k, doc }) => (['proforma', 'bill'].includes(k) && doc.payments?.length && num(doc.due) <= 0 ? (k === 'bill' ? 'V' : 'C') + doc._id : '')
const FACTS = e => ({ date: e.date, docNo: e.ref, account: e.code, journal: e.via || { proforma: 'Sales', bill: 'Purchases' }[e.k] || e.doc.journal?.name || 'Miscellaneous', narration: e.label === e.ref ? '' : e.label, note: e.doc.reversalOf ? `Reversal of ${e.doc.reversalOf.name}` : e.doc.reference || '', due: e.doc.dueDate, match: settled(e), fcy: inCur(e, e.debit - e.credit), cur: curOf(e), partner: e.partner })
const FCY = [N('fcy', 'FCY Amount'), C('cur', 'Currency')], SIDES = [M('start', 'Opening Balance'), M('debit', 'Debit'), M('credit', 'Credit'), M('balance', 'Balance')]
// One line per account or partner that opens into its entries with a running balance. `count` is a number of the entries to add up as well.
const fold = (es, p, key, { more = FACTS, subtotal, count } = {}) => [...Map.groupBy(es, key)].sort((a, b) => String(a[0]).localeCompare(b[0])).flatMap(([label, g]) => {
  const start = net(g.filter(e => e.date < p.from)), cur = g.filter(e => e.date >= p.from); let bal = start; if (!start && !cur.length) return []
  const lines = cur.map(e => ({ ...more(e), level: 1, label: e.ref, debit: e.debit, credit: e.credit, balance: bal = round(bal + e.debit - e.credit), open: e.open })), sums = { start, debit: sum(cur, e => e.debit), credit: sum(cur, e => e.credit), balance: round(start + net(cur)), ...(count ? { [count]: sum(lines, l => l[count]) || null } : {}) }
  return [{ label, head: true, shut: true, ...sums }, ...lines, ...(subtotal && cur.length ? [{ label: `Total ${label}`, level: 1, sub: true, ...sums }] : [])]
})
// The shipments and jobs behind some documents, for container and route columns.
const jobsOf = async docs => new Map((await Promise.all(['house', 'master', 'job'].map(async k => (await all(k, { _id: { $in: [...new Set(docs.map(d => d[k]?.id).filter(Boolean))] } })).map(j => [k + j._id, j])))).flat())
const jobIn = (jobs, d) => ['house', 'master', 'job'].map(k => d[k] && jobs.get(k + d[k].id)).find(Boolean)
const ofPartner = async (p, codes) => (await ledger(p)).filter(e => codes.includes(e.code) && (!p.partner || e.partnerId === p.partner))
const partnerLedger = async p => ({ cols: [C('label', 'Partner / document'), C('date', 'Date', 'date'), C('docNo', 'Doc. No.'), C('account', 'Account'), C('journal', 'Journal'), C('note', 'Reference'), C('due', 'Due Date', 'date'), C('match', 'Matching Number'), ...FCY, ...SIDES], rows: fold(await ofPartner(p, { Payable: ['2000'], Receivable: ['1100'] }[p.f.side] || ['1100', '2000']), p, e => e.partner, { subtotal: true }), noTotalOf: ['fcy'] })
const statement = code => async p => {
  const es = await ofPartner(p, [code]), jobs = await jobsOf(es.map(e => e.doc)), own = e => ['proforma', 'bill'].includes(e.k) && e.label === e.ref // the document itself, not a payment on it
  const more = e => { const d = e.doc, boxes = own(e) && sg(d) > 0 ? jobIn(jobs, d)?.containers || [] : []; return { date: e.date, narration: e.label === e.ref ? e.ref : `${e.ref} ${e.label.toLowerCase()}`, boxType: [...new Set(boxes.map(c => c.type?.name || c.type).filter(Boolean))].join(', '), boxes: sum(boxes, c => c.count ?? 1) || null, fcy: inCur(e, e.debit - e.credit), cur: curOf(e), paid: own(e) ? (num(d.due) <= 0 ? 'Paid' : num(d.paid) > 0 ? 'Partially Paid' : 'Not Paid') : '' } }
  return { cols: [C('label', 'Partner / document'), C('date', 'Date', 'date'), C('narration', 'Label'), C('boxType', 'Container Type'), N('boxes', 'Container Count'), N('fcy', 'Amount Currency'), C('cur', 'Currency'), C('paid', 'Payment Status'), M('start', 'Opening Balance'), M('debit', 'Amount Debit'), M('credit', 'Amount Credit'), M('balance', 'Amount Balance')], rows: fold(es, p, e => e.partner, { more, subtotal: true, count: 'boxes' }), noTotalOf: ['fcy'] }
}
async function openDocs(k, p) {
  const who = k === 'proforma' ? 'customer' : 'vendor', by = p.partner || p.f.customer
  const docs = (await all(k, { booked: true, date: { $lte: p.to }, ...own(p.company), ...(p.f.salesAgent ? { 'salesAgent.id': p.f.salesAgent } : {}), ...(by ? { [who + '.id']: by } : {}) })).map(d => ({ k, d, who: nm(d[who]), due: round(sg(d) * (d.total - num(d.tdsTotal) - sum((d.payments || []).filter(x => x.date <= p.to), x => x.amount))) }))
  const free = p.f.salesAgent ? [] : (await all('payment', { state: 'Posted', account: null, unallocated: { $gt: 0 }, direction: k === 'proforma' ? 'Receipt' : 'Payment', date: { $lte: p.to }, ...own(p.company), ...(by ? { 'partner.id': by } : {}) })).map(d => ({ k: 'payment', d: { ...d, total: -d.unallocated }, who: nm(d.partner), due: -d.unallocated }))
  // A document with a payment schedule counts part by part, each on its own due date. What was paid by then went to the earliest parts.
  const parts = x => { const l = x.d.installments || [], s = sg(x.d); if (l.length < 2 || s * x.due <= 0) return [x]; const all = payParts(l, round(sum(l, p => p.amount) - s * x.due)); return all.map(p => ({ ...x, d: { ...x.d, dueDate: p.dueDate, total: p.amount }, due: s * p.due })) }
  return [...docs.flatMap(parts), ...free].filter(x => x.due)
}
const dueDay = (p, d) => ((p.f.basedOn || p.f.dueBasis) === 'Invoice Date' ? d.date : d.dueDate || d.date), lateBy = (p, d) => Math.max(0, Math.round((Date.parse(p.to) - Date.parse(dueDay(p, d))) / 864e5))
const outstanding = k => async p => ({ asOf: true, cols: [C('who', 'Partner'), C('ref', 'Document'), C('date', 'Date', 'date'), C('dueDate', 'Due date', 'date'), M('total', 'Total'), M('due', 'Outstanding'), N('late', 'Days overdue')], rows: (await openDocs(k, p)).filter(({ d }) => !p.f.overdue || (p.f.overdue === 'Overdue') === lateBy(p, d) > 0).sort((a, b) => a.who.localeCompare(b.who)).map(({ k, d, who, due }) => ({ who, ref: d.ref, date: d.date, dueDate: d.dueDate, total: d.total, due, late: lateBy(p, d), open: at(k, d) })), noTotalOf: ['late'] })
// Open documents per partner, oldest first. What we owe is negative, as in the ledger.
const openBy = async (k, p) => { const s = k === 'bill' ? -1 : 1; return [...Map.groupBy((await openDocs(k, p)).map(x => ({ ...x, due: s * x.due, total: s * (x.d.total < 0 ? 1 : sg(x.d)) * x.d.total })), x => x.who)].sort((a, b) => a[0].localeCompare(b[0])).map(([who, g]) => [who, g.sort((a, b) => dueDay(p, a.d).localeCompare(dueDay(p, b.d)))]) }
const dueStatement = k => async p => {
  const by = await openBy(k, p), jobs = await jobsOf(by.flatMap(([, g]) => g.map(x => x.d)))
  return { asOf: true, cols: [C('label', 'Partner / document'), C('date', 'Date', 'date'), C('docNo', 'Voucher Number'), C('narration', 'Narration'), C('due', 'Due Date', 'date'), M('amount', 'Amount'), M('os', 'O/S Amount'), M('running', 'Running Total'), N('late', 'Ageing')], noTotalOf: ['amount', 'running', 'late'],
    rows: by.flatMap(([label, g]) => { let run = 0; const os = sum(g, x => x.due); return [{ label, head: true, shut: true, os, running: os }, ...g.map(x => { const j = jobIn(jobs, x.d); return { level: 1, label: x.d.ref, date: x.d.date, docNo: x.d.ref, narration: j ? `${j.hblNo || j.ref}${j.originPort || j.destinationPort ? `: ${lane(j)}` : ''}` : x.k === 'payment' ? 'Not allocated' : '', due: x.d.dueDate, amount: x.total, os: x.due, running: run = round(run + x.due), late: lateBy(p, x.d), open: at(x.k, x.d) } })] }) }
}
const aged = k => async p => {
  const step = Math.max(1, Math.round(p.f.days || 30)), keys = [0, 1, 2, 3, 4, 5].map(i => 'b' + i), total = g => ({ ...Object.fromEntries(keys.map(b => [b, sum(g, x => x.b === b && x.due)])), total: sum(g, x => x.due) }), code = k === 'bill' ? '2000' : '1100'
  return { asOf: true, noTotalOf: ['fcy'], cols: [C('label', 'Partner / document'), C('narration', 'Label'), C('date', k === 'bill' ? 'Bill Date' : 'Invoice Date', 'date'), C('due', 'Due Date', 'date'), N('fcy', 'Amount Currency'), C('cur', 'Currency'), C('account', 'Account'), M('b0', `As of ${p.to}`), ...[1, 2, 3, 4].map(i => M('b' + i, `${step * (i - 1) + 1} - ${step * i}`)), M('b5', `> ${step * 4}`), M('total', 'Total')],
    rows: (await openBy(k, p)).flatMap(([label, xs]) => { const g = xs.map(x => ({ ...x, b: 'b' + Math.min(5, Math.ceil(lateBy(p, x.d) / step)) })); return [{ label, head: true, shut: true, ...total(g) }, ...g.map(x => ({ level: 1, label: x.d.ref, narration: (x.d.house || x.d.master || x.d.job)?.name || '', date: x.d.date, due: x.d.dueDate, fcy: inCur({ k: x.k, doc: x.d }, x.due), cur: curOf({ k: x.k, doc: x.d }), account: code, ...total([x]), open: at(x.k, x.d) })), { label: `Total ${label}`, level: 1, sub: true, ...total(g) }] }) }
}
const missing = (kind, k = 'house') => async p => ({ cols: [C('ref', 'Shipment'), C('date', 'Date', 'date'), C('customer', 'Customer'), C('lane', 'Trade lane'), C('state', 'Status')], rows: (await inPeriod(k, p)).filter(kind).map(d => ({ ref: d.ref, date: d.date, customer: nm(d.customer), lane: lane(d), state: d.state, open: at(k, d) })) })
const chargesIn = async (p, kind) => { const { charge, ...f } = p.f, by = new Map((await ships({ ...p, f })).map(d => [d.k + d._id, d])); return (await all('charge', { ...(kind ? { kind } : {}), ...(charge ? { 'charge.id': charge } : {}) })).map(c => ({ c, d: by.get(shipOf(c)) })).filter(x => x.d) }
const MONTH = d => d.date?.slice(0, 7) || 'Not set', MODE = d => (d.transportMode ? `${listLabel('mode', d.transportMode)} · ${listLabel('shipType', d.shipmentType)}` : 'Service job')
const PRODUCT = d => [d.transportMode, d.shipmentType, d.cargoType].filter(Boolean).join('-') || 'Service job'
const DIMS = { 'Mode / type': MODE, 'Freight product': PRODUCT, Month: MONTH, Customer: d => nm(d.customer), 'Sales agent': d => nm(d.salesAgent), Carrier: d => nm(line(d)), 'Trade lane': lane, Company: d => nm(d.company), Status: d => d.state }
export const REPORTS = {
  salesReportByCustomer: shipBy('Customer', d => nm(d.customer)), salesReportByShippingLines: shipBy('Shipping line', d => nm(line(d))),
  shipperWiseReport: shipBy('Shipper', d => nm(d.shipper), VOL, vol), customerWiseReport: shipBy('Customer', d => nm(d.customer), VOL, vol),
  async shipmentAnalysis(p) { // with a column dimension this is a pivot table
    const rowBy = p.f.rowBy || 'Month', key = DIMS[rowBy], mk = p.f.measure || 'count', colBy = p.f.colBy, then = p.f.thenBy && p.f.thenBy !== rowBy && DIMS[p.f.thenBy], ds = await ships(p)
    const got = g => { const f = k => sum(g, d => d.fin?.[k]), recRev = f('paidRev'), recCost = f('paidCost'); return { recRev, recCost, recMargin: round(recRev - recCost) } }
    const value1 = g => ({ count: g.length, teu: teu(g), ...vol(g), packs: sum(g, d => d.packs), containers: sum(g, d => d.containerCount), chargeable: sum(g, d => d.chargeable), ...fin(g), ...got(g) })
    const order = (by, k) => (by === 'Month' ? (a, b) => a.name.localeCompare(b.name) : (a, b) => b.v[k] - a.v[k]), list = (g, of, by) => inGroups(g, of).map(x => ({ ...x, v: value1(x.g) })).sort(order(by, 'count'))
    if (!colBy) return { cols: [C('label', then ? `${rowBy} / ${p.f.thenBy}` : rowBy), N('count', 'Shipments'), N('teu', 'TEU'), ...VOL, N('packs', 'Packages'), N('containers', 'Containers'), ...FIN, M('recRev', 'Revenue received'), M('recCost', 'Cost paid'), M('recMargin', 'Received margin')],
      rows: list(ds, key, rowBy).flatMap(({ name, g, v }) => [{ label: name, ...v, ...(then && { head: true, shut: true }) }, ...(then ? list(g, then, p.f.thenBy).map(x => ({ level: 1, label: x.name, ...x.v })) : [])]) }
    const of = DIMS[colBy], heads = [...new Set(ds.map(of))].sort(), value = g => value1(g)[mk], type = /^(est|act|rec)/.test(mk) ? 'money' : 'num'
    return { cols: [C('name', rowBy), ...heads.map((h, i) => C('c' + i, h, type)), C('total', 'Total', type)], rows: group(ds, key, g => ({ ...Object.fromEntries(heads.map((h, i) => ['c' + i, value(g.filter(d => of(d) === h))])), total: value(g) })).sort(rowBy === 'Month' ? (a, b) => a.name.localeCompare(b.name) : desc('total')) }
  },
  salespersonWiseTeusAndProfitabilityReport: shipFold('Salesperson', d => nm(d.salesAgent)), carrierWiseInvoiceTeusReport: shipBy('Carrier', d => nm(line(d))), tradelineWiseCarrierTeusInvoiceReport: shipFold('Trade lane / carrier', d => `${lane(d)} · ${nm(line(d))}`),
  shipmentProfitReport: profitRows, shipmentProfitabilityReport: profitRows,
  async customerVolumeReport(p) { return { cols: [C('name', 'Customer'), N('count', 'Shipments'), N('teu', 'TEU'), ...VOL, N('packs', 'Packages')], rows: group(await inPeriod('house', p), d => nm(d.customer), g => ({ count: g.length, teu: teu(g), ...vol(g), packs: sum(g, d => d.packs) })).sort(desc('count')) } },
  async customDutyReport(p) { return { cols: [C('ref', 'Shipment'), C('customer', 'Customer'), C('decl', 'Declaration no.'), C('date', 'Declaration date', 'date'), C('boe', 'BOE no.'), C('loc', 'Custom location'), M('duty', 'Duty amount')], rows: (await inPeriod('house', p)).filter(d => d.customRequired).map(d => ({ ref: d.ref, customer: nm(d.customer), decl: d.declarationNumber, date: d.declarationDate, boe: d.boeNumber, loc: d.customLocation?.name, duty: d.dutyAmount, open: at('house', d) })) } },
  async chargeWiseShipmentEstimatedVsActual(p) { return { cols: [C('name', 'Charge'), M('estRev', 'Est. revenue'), M('actRev', 'Invoiced'), M('estCost', 'Est. cost'), M('actCost', 'Billed')], rows: group(await chargesIn(p), x => nm(x.c.charge), g => { const f = (kind, k) => sum(g.filter(x => x.c.kind === kind && (!k || x.c[k])), x => x.c.amount); return { estRev: f('revenue'), actRev: f('revenue', 'proforma'), estCost: f('cost'), actCost: f('cost', 'bill') } }).sort(desc('estRev')), note: 'Invoiced and billed include charges on documents that are not approved or posted yet.' } },
  async chargeWiseCostAnalysis(p) {
    let xs
    if (p.f.costBasis === 'Bill Date') { const by = new Map((await inPeriod('bill', { ...p, f: {} }, { state: { $ne: 'Cancelled' } })).map(b => [b._id, b])); xs = (await all('charge', { kind: 'cost', bill: { $ne: null }, ...(p.f.charge ? { 'charge.id': p.f.charge } : {}) })).filter(c => by.has(c.bill.id)).map(c => ({ c, d: by.get(c.bill.id) }))
      // Bills without a shipment or job, such as rent, have lines but no charges.
      const charged = new Set(xs.map(x => x.c.bill.id)); if (!p.f.linkedOnly) for (const b of by.values()) if (!b.house && !b.master && !b.job && !charged.has(b._id)) for (const l of b.lines || []) if (!p.f.charge || l.charge?.id === p.f.charge) xs.push({ d: b, c: { charge: l.charge || (l.description ? { name: l.description } : null), partner: b.vendor, amount: (b.moveType === 'Debit Note' ? -1 : 1) * num(l.subtotal) } })
    } else xs = await chargesIn(p, 'cost')
    const dim = p.f.costBy || 'Charge', key = { Charge: x => nm(x.c.charge), Creditor: x => nm(x.c.partner), Month: x => MONTH(x.d), Customer: x => nm(x.d.customer) }[dim], t = sum(xs, x => x.c.amount)
    return { cols: [C('name', dim), N('count', 'Lines'), M('cost', 'Cost'), M('avg', 'Average per line'), N('share', 'Share %')], rows: group(xs, key, g => { const cost = sum(g, x => x.c.amount); return { count: g.length, cost, avg: round(cost / g.length), share: pct(cost, t) } }).sort(desc('cost')), noTotalOf: ['avg', 'share'] }
  },  async invoiceVendorBillReport(p) {
    const booked = p.f.dateBasis === 'By booking date', wide = booked ? { ...p, from: '0000', to: '9999' } : p; let [i, b] = await Promise.all([p.f.docKind === 'Vendor bills' ? [] : inPeriod('proforma', wide, { state: { $ne: 'Cancel' } }), p.f.docKind === 'Pro forma invoices' ? [] : inPeriod('bill', wide, { state: { $ne: 'Cancelled' } })])
    if (booked) { const on = new Set((await Promise.all(['house', 'master', 'job'].map(async k => (await inPeriod(k, { ...p, f: {} }, {})).map(d => k + d._id)))).flat()), keep = d => ['house', 'master', 'job'].some(k => d[k] && on.has(k + d[k].id)); i = i.filter(keep); b = b.filter(keep) }
    const { proformaNo, billNo } = p.f; if (proformaNo || billNo) [i, b] = await Promise.all([proformaNo ? all('proforma', { _id: proformaNo, ...own(p.company) }) : [], billNo ? all('bill', { _id: billNo, ...own(p.company) }) : []]) // a chosen document shows whatever its date
    return { cols: [C('kind', 'Document'), C('ref', 'Number'), C('date', 'Date', 'date'), C('who', 'Partner'), C('ship', 'Shipment / job'), M('untaxed', 'Untaxed'), M('tax', 'Tax'), M('total', 'Total'), M('due', 'Due'), C('state', 'Status')], rows: [...i.map(d => ['proforma', d, d.moveType, d.customer]), ...b.map(d => ['bill', d, d.moveType, d.vendor])].map(([k, d, kind, who]) => ({ kind, ref: d.ref, date: d.date, who: nm(who), ship: (d.house || d.master || d.job)?.name, untaxed: d.untaxed, tax: d.taxTotal, total: d.total, due: d.due, state: d.state, open: at(k, d) })), noTotal: true } },
  async customerStatusReport(p) { const ds = await inPeriod('house', p, {}), states = [...new Set(ds.map(d => d.state))]; return { cols: [C('name', 'Customer'), ...states.map(s => N(s, s)), N('total', 'Total')], rows: group(ds, d => nm(d.customer), g => ({ ...Object.fromEntries(states.map(s => [s, g.filter(d => d.state === s).length])), total: g.length })).sort(desc('total')) } },
  async quoteAnalysisByStatus(p) { // every status change in the period, from the quotes' own history
    const { state, ...f } = p.f, quotes = new Map((await all('quote', { ...own(p.company), ...narrow('quote', f) })).map(q => [q._id, q])), dim = p.f.histBy || 'Quote'
    const log = (await db.collection('chatter').find({ model: 'quote', 'changes.label': 'Status', at: { $gte: p.from, $lte: p.to + 'T99' } }).sort({ at: 1 }).toArray()).filter(x => quotes.has(x.id)).map(x => ({ level: 1, quote: quotes.get(x.id).ref, status: x.changes.find(c => c.label === 'Status').to, date: x.at.slice(0, 10), user: x.user, open: at('quote', { _id: x.id }) })).filter(x => !state || x.status === state)
    const key = { Status: 'status', Quote: 'quote', 'Changed Date': 'date', User: 'user' }[dim]
    return { cols: [C('label', dim), C('quote', 'Quote'), C('status', 'Status'), C('date', 'Changed on', 'date'), C('user', 'Status changed by'), N('count', 'Changes')], rows: [...Map.groupBy(log, x => x[key])].sort((a, b) => b[1].length - a[1].length).flatMap(([label, g]) => [{ label, head: true, count: g.length }, ...g]), noTotal: true }
  },
  async salesAgentReport({ f: { agentView, ...f }, ...rest }) {
    const p = { ...rest, f }; if (agentView === 'Totals per agent') return agentTotals(p)
    const money = (d, k) => num(d.totals?.[k]), sums = g => Object.fromEntries(['revenue', 'cost', 'profit'].map(k => [k, sum(g, d => money(d, k))])), by = [...Map.groupBy(await inPeriod('quote', p, {}), d => nm(d.salesAgent))].sort((a, b) => a[0].localeCompare(b[0]))
    return { cols: [C('ref', 'Quotation Number'), C('date', 'Date', 'date'), C('customer', 'Customer'), C('mode', 'Transport Mode'), C('type', 'Shipment Type'), C('cargo', 'Cargo Type'), C('origin', 'Origin'), C('destination', 'Destination'), M('revenue', 'Estimated Total Revenue'), M('cost', 'Estimated Total Cost'), M('profit', 'Estimated Profit')], noTotal: true,
      rows: by.flatMap(([label, g]) => [{ label, head: true, ...sums(g) }, ...g.map(d => ({ level: 1, ref: d.ref, date: d.date, customer: d.customer?.name, mode: listLabel('mode', d.transportMode), type: listLabel('shipType', d.shipmentType), cargo: listLabel('cargo', d.cargoType), origin: (d.origin || d.originPort)?.name, destination: (d.destination || d.destinationPort)?.name, ...sums([d]), open: at('quote', d) }))]) }
  },
  async opportunityDetailReport(p) { return { cols: [C('ref', 'Opportunity'), C('date', 'Date', 'date'), C('customer', 'Customer'), C('type', 'Type'), C('mode', 'Mode'), C('lane', 'Trade lane'), C('agent', 'Sales agent'), C('state', 'Status')], rows: (await inPeriod('opportunity', p, {})).map(d => ({ ref: d.ref, date: d.date, customer: nm(d.customer), type: d.oppType, mode: listLabel('mode', d.transportMode), lane: lane(d), agent: nm(d.salesAgent), state: d.state, open: at('opportunity', d) })) } },
  async customerVisitReport(p) { return { cols: [C('date', 'Visit date', 'date'), C('customer', 'Customer'), C('mode', 'Mode'), C('by', 'Visited by'), C('purpose', 'Purpose'), C('next', 'Next follow-up', 'date'), C('notes', 'Notes')], rows: (await all('opportunity', { ...own(p.company), ...narrow('opportunity', { ...p.f, salesAgent: undefined }) })).flatMap(d => (d.visits || []).filter(v => v.date >= p.from && v.date <= p.to && (!p.f.salesAgent || v.visitedBy?.id === p.f.salesAgent)).map(v => ({ date: v.date, customer: nm(d.customer), mode: v.mode, by: nm(v.visitedBy), purpose: v.purpose, next: v.nextVisit, notes: v.notes, open: at('opportunity', d) }))) } },
  // The charges of a quote by carrier when it compares carriers, by transport mode when it has several.
  async quoteChargesSummary(p) {
    const quotes = p.f.quote ? await all('quote', { _id: p.f.quote }) : await inPeriod('quote', p, {})
    const rows = quotes.flatMap(q => [...Map.groupBy((q.charges || []).filter(c => c.include !== false).map(c => ({ ...c, by: q.multimodalShipment ? listLabel('mode', c.legMode || q.transportMode) || 'Not set' : q.multiCarrier ? nm(c.carrier) : 'All charges' })), c => `${c.by}|${c.charge?.id}|${c.basis}`).values()].map(g => { const buy = sum(g, c => num(c.units) * num(c.buy)), sell = sum(g, c => num(c.units) * num(c.sell)); return { quote: q.ref, by: g[0].by, name: nm(g[0].charge), basis: g[0].basis, units: sum(g, c => num(c.units)), buy, sell, profit: round(sell - buy), margin: pct(sell - buy, sell), open: at('quote', q) } }).sort((a, b) => a.by.localeCompare(b.by) || b.sell - a.sell))
    return { asOf: !!p.f.quote, cols: [C('quote', 'Quote'), C('by', 'Carrier / Mode'), C('name', 'Charge'), C('basis', 'Measurement Basis'), N('units', 'Units'), M('buy', 'Cost'), M('sell', 'Revenue'), M('profit', 'Profit'), N('margin', 'Margin %')], rows, noTotalOf: ['units'] }
  },
  async chargesWiseQuotationReport(p) { return { cols: [C('name', 'Charge'), N('count', 'Quote lines'), M('buy', 'Cost'), M('sell', 'Revenue'), M('profit', 'Profit')], rows: group((await inPeriod('quote', p, {})).flatMap(q => (q.charges || []).filter(c => c.include !== false)), c => nm(c.charge), g => { const buy = sum(g, c => c.units * c.buy), sell = sum(g, c => c.units * c.sell); return { count: g.length, buy, sell, profit: round(sell - buy) } }).sort(desc('sell')) } },
  async priceList(p) {
    const [lists, items] = await Promise.all([all('pricelist', p.f.pricelist ? { _id: p.f.pricelist } : { active: { $ne: false } }), all('chargeMaster', p.f.charge ? { $or: [{ _id: p.f.charge }, { 'variantOf.id': p.f.charge }] } : {})]), steps = l => [...new Set([0, ...(l.rules || []).map(r => num(r.minQty))])].sort((a, b) => a - b)
    const rows = lists.flatMap(l => items.flatMap(i => steps(l).map(n => ({ n, price: priceOf(i, l.rules, n, p.to, true) })).filter(x => x.price !== null).map(({ n, price }) => ({ list: l.name, name: i.name, basis: i.basis, minQty: n, normal: num(i.sell), price, cost: num(i.buy), margin: pct(price - num(i.buy), price), open: at('chargeMaster', i) }))))
    return { asOf: true, noTotal: true, cols: [C('list', 'Price List'), C('name', 'Product'), C('basis', 'Measurement Basis'), N('minQty', 'From Quantity'), M('normal', 'Sales Price'), M('price', 'List Price'), M('cost', 'Cost'), N('margin', 'Margin %')], rows }
  },
  async grandDiscrepancyReport(p) { return { noTotal: true, cols: [C('date', 'Date', 'date'), C('run', 'Import'), C('model', 'Model'), N('row', 'Row'), C('field', 'Field'), C('value', 'Value'), C('problem', 'Problem')], rows: (await all('etlRun', { createdAt: { $gte: p.from, $lte: p.to + 'T99' } })).flatMap(r => (r.problems || []).map(x => ({ date: r.createdAt.slice(0, 10), run: r.name, model: listLabel('mapModel', r.model), ...x, open: at('etlRun', r) }))) } },
  async invoiceAnalysis(p) { // by document, or by line when a dimension belongs to the lines; with a column dimension this is a pivot table
    const side = p.f.side === 'Payable' ? 'bill' : 'proforma', { customer, ...f } = p.f, where = side === 'bill' ? { ...f, vendor: customer } : p.f, note = p.f.docType && { Invoices: { $not: /Note$/ }, 'Credit Notes': /Note$/ }[p.f.docType]
    const cats = new Map((await all('chargeMaster')).map(c => [c._id, nm(c.category)])), DIM = { Month: x => MONTH(x.d), 'Due Month': x => x.d.dueDate?.slice(0, 7) || 'Not set', Customer: x => nm(x.d.customer || x.d.vendor), Salesperson: x => nm(x.d.salesAgent), 'Product Category': x => cats.get(x.l.charge?.id) || 'Not set', Status: x => x.d.state, 'Analytic Account': x => nm(x.l.analytic), Company: x => nm(x.d.company) }
    const rowBy = p.f.invoiceBy || 'Month', colBy = p.f.invoiceCol, byLine = [rowBy, colBy].some(x => /Category|Analytic/.test(x)), items = (await inPeriod(side, { ...p, f: where }, { booked: true, ...(note ? { moveType: note } : {}) })).flatMap(d => (d.lines?.length ? d.lines : [{}]).map(l => ({ d, l, s: sg(d) })))
    const calc = g => { const ds = [...new Set(g.map(x => x.d))], qty = sum(g, x => x.s * num(x.l.qty)), untaxed = sum(g, x => x.s * num(x.l.subtotal)), tax = sum(g, x => x.s * num(x.l.taxAmt)), of = k => sum(ds, d => sg(d) * num(d[k])); return { count: ds.length, qty, untaxed, price: qty ? round(untaxed / qty) : 0, tax: byLine ? tax : of('taxTotal'), total: byLine ? round(untaxed + tax) : of('total'), paid: of('paid'), due: of('due') } }
    const order = k => (/Month/.test(rowBy) ? (a, b) => a.name.localeCompare(b.name) : desc(k)), what = p.f.invoiceMeasure || 'untaxed', type = ['count', 'qty'].includes(what) ? 'num' : 'money'
    if (!colBy) return { cols: [C('name', rowBy), N('count', 'Documents'), N('qty', 'Product Quantity'), M('price', 'Average Price'), M('untaxed', 'Untaxed Total'), M('tax', 'Tax'), M('total', 'Total'), ...(byLine ? [] : [M('paid', 'Paid'), M('due', 'Due')])], rows: group(items, DIM[rowBy], calc).sort(order(what)), chart: what, noTotalOf: byLine ? ['price', 'count'] : ['price'] }
    const heads = [...new Set(items.map(DIM[colBy]))].sort(); return { cols: [C('name', rowBy), ...heads.map((h, i) => C('c' + i, h, type)), C('sum', 'Total', type)], rows: group(items, DIM[rowBy], g => ({ ...Object.fromEntries(heads.map((h, i) => ['c' + i, calc(g.filter(x => DIM[colBy](x) === h))[what]])), sum: calc(g)[what] })).sort(order('sum')), chart: 'sum', noTotal: what === 'price' || (what === 'count' && byLine) }
  },
  async depreciationSchedule(p) { return { asOf: true, cols: [C('name', 'Name'), C('kind', 'Type'), C('start', 'Acquired', 'date'), M('cost', 'Original value'), N('count', 'Recognitions'), N('done', 'Recognized so far'), M('acc', 'Accumulated'), M('book', 'Book value')], rows: (await all('asset', { state: { $in: ['Running', 'Closed'] }, acquired: { $lte: p.to }, ...own(p.company) })).map(a => { const g = (a.schedule || []).filter(l => l.date <= p.to), acc = sum(g, l => l.amount); return { name: a.name, kind: a.kind, start: a.acquired, cost: a.value, count: a.schedule?.length, done: g.length, acc, book: round(a.value - acc), open: at('asset', a) } }), noTotalOf: ['count', 'done'], note: 'Lines up to today are in the ledger. A later date shows the plan.' } },
  async profitLoss(p) {
    const es = pick(await journal(p.to, p.company), p), rows = [], worn = e => e.type === 'Expense' && (e.code === '6300' || /depreciation/i.test(e.account)), v = (keep, s) => round(s * net(es.filter(keep)))
    const add = (label, balance, level, more) => rows.push({ label, balance, level, head: true, ...more }), part = (title, keep, s, level) => { add(title, v(keep, s), level, { shut: true }); for (const r of group(es.filter(keep), e => (e.code === '4000' || e.code === '5000' ? e.label : `${e.code} ${e.account}`), x => ({ balance: round(s * net(x)) })).sort(desc('balance'))) rows.push({ label: r.name, balance: r.balance, level: level + 1 }) }
    const main = e => e.code === '4000' || (e.type === 'Income' && e.k === 'proforma'), other = e => e.type === 'Income' && !main(e), cost = e => e.type === 'Cost of Revenue', out = e => e.type === 'Expense', rev = v(main, -1), gross = round(rev - v(cost, 1)), inc = round(rev + v(other, -1))
    add('Income', inc, 0); add('Gross Profit', gross, 1); part('Operating Income', main, -1, 2); part('Cost of Revenue', cost, 1, 2); part('Other Income', other, -1, 1); add('Expenses', v(out, 1), 0); part('Expenses', e => out(e) && !worn(e), 1, 1); part('Depreciation', worn, 1, 1); add('Net Profit', round(inc - v(cost, 1) - v(out, 1)), 0)
    return { cols: [C('label', 'Account'), M('balance', 'Balance')], rows, noTotal: true, note: `Gross margin ${pct(gross, rev)}%.` }
  },
  async financeReport(p) { // a report put together under Configuration, Account Finance Reports
    const r = p.f.financeReport && await col('financeReport').findOne({ _id: p.f.financeReport }); if (!r) return { cols: [C('label', 'Section'), M('balance', 'Balance')], rows: [], noTotal: true, note: 'Choose a report above.' }
    const from = r.byRange ? p.from : `${p.to.slice(0, 4)}-01-01`, only = r.byJournal && p.f.journal && await col('journal').findOne({ _id: p.f.journal }), kinds = new Map((await all('account')).map(a => [a.code, a.accType])), sections = r.sections || []
    const es = (await ledger(p)).filter(e => !only || inJournal(e, only))
    const of = (s, [a, b]) => { const codes = (s.accounts || '').split(/[\s,]+/).filter(Boolean); return !s.kind && !codes.length ? [] : es.filter(e => (s.scope === 'Up to the end of the period' ? e.date <= b : s.scope === 'Before the period' ? e.date < a : e.date >= a && e.date <= b) && (!s.kind || e.type === s.kind || kinds.get(e.code) === s.kind) && (!codes.length || codes.some(c => e.code.startsWith(c)))) }
    const spans = [['balance', [from, p.to]], ...(r.compare ? [['before', [yearBefore(from), yearBefore(p.to)]]] : [])], got = spans.map(([, span]) => sectionValues(sections, s => net(of(s, span)))), rows = []
    for (const [i, s] of sections.entries()) {
      const level = Math.max(0, num(s.level)), sign = /^-\s*sum$/.test((s.formula || '').trim()) ? -1 : 1, sets = spans.map(([, span]) => Map.groupBy(of(s, span), e => `${e.code} ${e.account}`))
      rows.push({ label: s.name || s.code, head: true, level, shut: !r.expanded, ...Object.fromEntries(spans.map(([key], j) => [key, got[j][i]])) })
      if (s.byAccount) for (const label of [...new Set(sets.flatMap(m => [...m.keys()]))].sort()) rows.push({ label, level: level + 1, ...Object.fromEntries(spans.map(([key], j) => [key, round(sign * net(sets[j].get(label) || []))])) })
    }
    return { name: r.name, asOf: !r.byRange, cols: [C('label', 'Section'), M('balance', r.byRange ? 'Balance' : `As of ${p.to}`), ...(r.compare ? [M('before', 'A year earlier')] : [])], rows, noTotal: true, note: p.f.journal && !r.byJournal ? 'This report does not allow a filter by journal.' : undefined }
  },
  async balanceSheet(p) {
    const es = await journal(p.to, p.company), rows = [], { byId } = await chart(), v = (keep, s) => round(s * net(es.filter(keep)))
    // Accounts that hold fixed assets: the fixed ones, and those chosen on an asset. Deferred expenses are prepayments.
    const worth = new Set(['1500', '1510']), ahead = new Set(['1600']); for (const e of es) if (e.k === 'asset') for (const f of ['assetAccount', 'depreciationAccount']) (e.doc.kind === 'Asset' ? worth : ahead).add(byId.get(e.doc[f]?.id)?.[0])
    const asset = e => e.type === 'Asset', bank = e => asset(e) && e.cash, owed = e => asset(e) && !e.cash && e.code === '1100', fixed = e => asset(e) && !bank(e) && !owed(e) && worth.has(e.code), pre = e => asset(e) && !bank(e) && !owed(e) && !fixed(e) && ahead.has(e.code), rest = e => asset(e) && ![bank, owed, fixed, pre].some(f => f(e))
    const debt = e => e.type === 'Liability', owe = e => debt(e) && e.code === '2000', result = e => ['Income', 'Cost of Revenue', 'Expense'].includes(e.type), kept = e => e.type === 'Equity', year = p.to.slice(0, 4) // ponytail: calendar year; use the company's fiscal year when one is set per company
    const add = (label, balance, level, more) => rows.push({ label, balance, level, head: true, ...more }), part = (title, keep, s, level) => { add(title, v(keep, s), level, { shut: true }); for (const [code, g] of [...Map.groupBy(es.filter(keep), e => e.code)].sort((a, b) => a[0].localeCompare(b[0]))) rows.push({ label: `${code} ${g[0].account}`, balance: round(s * net(g)), level: level + 1 }) }
    add('Assets', v(asset, 1), 0); add('Current Assets', v(e => asset(e) && !fixed(e), 1), 1); part('Bank and Cash Accounts', bank, 1, 2); part('Receivables', owed, 1, 2); part('Current Assets', rest, 1, 2); part('Prepayments', pre, 1, 2); part('Plus Fixed Assets', fixed, 1, 1)
    add('Liabilities', v(debt, -1), 0); add('Current Liabilities', v(debt, -1), 1); part('Current Liabilities', e => debt(e) && !owe(e), -1, 2); part('Payables', owe, -1, 2)
    add('Equity', v(e => result(e) || kept(e), -1), 0); add('Unallocated Earnings', v(result, -1), 1); add('Current Year Earnings', v(e => result(e) && e.date.slice(0, 4) === year, -1), 2); add('Previous Years Unallocated Earnings', v(e => result(e) && e.date.slice(0, 4) < year, -1), 2); part('Retained Earnings', kept, -1, 1)
    add('Liabilities + equity', v(e => debt(e) || result(e) || kept(e), -1), 0)
    return { asOf: true, cols: [C('label', 'Account'), M('balance', `As of ${p.to}`)], rows, noTotal: true }
  },
  async trialBalance(p) {
    const es = await ledger(p), up = x => Math.max(0, x), shown = new Set((await accounts(p, es)).map(a => a[0]))
    return { cols: [C('label', 'Account'), M('openDebit', 'Opening Debit'), M('openCredit', 'Opening Credit'), M('debit', 'Debit'), M('credit', 'Credit'), M('closeDebit', 'Closing Debit'), M('closeCredit', 'Closing Credit')], rows: fold(es.filter(e => shown.has(e.code)), p, e => `${e.code} ${e.account}`, { more: () => ({}) }).map(({ start, balance, ...r }) => (r.head ? { ...r, code: r.label.split(' ')[0], close: balance, openDebit: up(start), openCredit: up(-start), closeDebit: up(balance), closeCredit: up(-balance) } : r)) }
  },
  async generalLedger(p) {
    const es = await ledger(p), shown = new Set((await accounts(p, es)).map(a => a[0]))
    return { cols: [C('label', 'Account / entry'), C('date', 'Date', 'date'), C('narration', 'Label'), C('note', 'Communication'), C('partner', 'Partner'), ...FCY, ...SIDES], rows: fold(es.filter(e => shown.has(e.code) && (!p.partner || e.partnerId === p.partner)), p, e => `${e.code} ${e.account}`), noTotalOf: ['fcy'] }
  },
  async taxReport(p) { // base and tax of sales and purchases per tax, then what is due
    if (p.f.taxBy === 'Tax Grid') {
      const taxes = new Map((await all('tax')).map(t => [t._id, t])), grids = new Map(), add = (grid, x) => grids.set(grid || 'No tax grid', round((grids.get(grid || 'No tax grid') || 0) + x))
      for (const k of ['proforma', 'bill']) for (const d of await inPeriod(k, p, { booked: true })) for (const l of d.lines || []) { const t = taxes.get(l.tax?.id); if (!t) continue; add(t.baseGrid, sg(d) * num(l.subtotal)); for (const x of taxShares(l, t, sg(d) < 0)) add(x.grid, sg(d) * x.amount) }
      return { cols: [C('label', 'Tax Grid'), M('balance', 'Balance')], rows: [...grids].sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true })).map(([label, balance]) => ({ label, balance })), noTotal: true }
    }
    const rates = new Map((await all('tax')).map(t => [t._id, t])), rows = [], part = (title, g, k) => { const t = sum(g, r => r[k]); rows.push({ label: title, head: true, shut: true, balance: t }, ...g.map(r => ({ label: r.name, level: 1, balance: r[k] }))); return t }
    const side = async k => group((await inPeriod(k, p, { booked: true })).flatMap(d => (d.lines || []).map(l => ({ ...l, s: sg(d) }))), l => l.tax?.name || 'No tax', g => ({ base: sum(g, l => l.s * l.subtotal), tax: sum(g, l => l.s * (l.taxAmt ?? round(l.subtotal * num(rates.get(l.tax?.id)?.rate) / 100))) })), out = await side('proforma'), into = await side('bill')
    part('VAT on Sales and all other Outputs (Base)', out, 'base'); part('VAT on Expenses and all other Inputs (Base)', into, 'base'); const a = part('VAT on Sales and all other Outputs (Tax)', out, 'tax'), b = part('VAT on Expenses and all other Inputs (Tax)', into, 'tax')
    rows.push({ label: 'Net VAT Due', head: true, shut: true, balance: round(a - b) }, { label: 'Tax due on sales', level: 1, balance: a }, { label: 'Tax to recover on expenses', level: 1, balance: round(-b) })
    return { cols: [C('label', 'Tax'), M('balance', 'Balance')], rows, noTotal: true }
  },
  partnerLedger, customerStatement: statement('1100'), vendorStatement: statement('2000'),
  customerDueReport: outstanding('proforma'), outstandingCustomerStatement: dueStatement('proforma'), outstandingVendorStatement: dueStatement('bill'),
  async balanceConfirmationReport(p) { const es = (await journal(p.to, p.company)).filter(e => ['1100', '2000'].includes(e.code) && (!p.partner || e.partnerId === p.partner)); return { asOf: true, cols: [C('name', 'Partner'), M('ar', 'They owe us'), M('ap', 'We owe them'), M('net', 'Net balance')], rows: group(es, e => e.partner, g => { const ar = net(g.filter(e => e.code === '1100')), ap = -net(g.filter(e => e.code === '2000')); return { ar, ap: round(ap), net: round(ar - ap) } }).filter(r => (r.ar || r.ap) && Math.abs(r.net) >= (p.f.minDue || 0)) } },
  agedReceivable: aged('proforma'), agedPayable: aged('bill'),
  async invoiceChargeWiseReport(p) { return { cols: [C('name', 'Charge'), N('count', 'Lines'), N('qty', 'Quantity'), M('total', 'Invoiced')], rows: group((await inPeriod('proforma', p, { booked: true })).flatMap(d => (d.lines || []).filter(l => !p.f.charge || l.charge?.id === p.f.charge).map(l => ({ ...l, s: sg(d) }))), l => nm(l.charge), g => ({ count: g.length, qty: sum(g, l => l.s * l.qty), total: sum(g, l => l.s * l.subtotal) })).sort(desc('total')) } },
  async customerWiseBillingReport(p) {
    const total = g => ({ count: g.length, untaxed: sum(g, d => sg(d) * d.untaxed), total: sum(g, d => sg(d) * d.total), paid: sum(g, d => sg(d) * d.paid), due: sum(g, d => sg(d) * d.due) }), gs = inGroups(await inPeriod('proforma', p, { booked: true }), d => nm(d.customer)).sort((a, b) => total(b.g).total - total(a.g).total)
    return { note: p.f.charge && 'Documents that contain the chosen charge. Amounts are for the whole document.', cols: [C('label', 'Customer'), C('date', 'Date', 'date'), C('ship', 'Shipment'), N('count', 'Documents'), M('untaxed', 'Untaxed'), M('total', 'Total'), M('paid', 'Paid'), M('due', 'Due')], rows: unfold(gs, total, d => ({ label: d.ref, date: d.date, ship: (d.house || d.master || d.job)?.name, ...total([d]), open: at('proforma', d) })) }
  },
  async consolidatedHouseShipmentReport(p) {
    const by = p.f.houseBy || 'Transport Mode', month = v => (v ? String(v).slice(0, 7) : 'Not set'), key = { 'Transport Mode': d => (d.transportMode ? listLabel('mode', d.transportMode) : 'Not set'), 'Shipment Type': d => (d.shipmentType ? listLabel('shipType', d.shipmentType) : 'Not set'), 'Cargo Type': d => (d.cargoType ? listLabel('cargo', d.cargoType) : 'Not set'), Status: d => d.state, 'Shipment Date': d => month(d.date), 'Created On': d => month(d.createdAt) }[by] || (d => month(d[by.toLowerCase()]))
    const ds = p.f.charge ? await ships({ ...p, f: { ...p.f, jobs: 'Shipments only' } }) : await inPeriod('house', p, {}), total = g => ({ count: g.length, teu: teu(g), weight: sum(g, d => d.grossWeight), rev: sum(g, d => d.fin?.estRev), cost: sum(g, d => d.fin?.estCost) })
    return { note: p.f.charge && 'Revenue and cost are those of the chosen charge.', cols: [C('label', `${by} / shipment`), N('count', 'Shipments'), C('hbl', 'House BL'), C('date', 'Shipment date', 'date'), C('customer', 'Customer'), C('company', 'Company'), C('importType', 'Import type'), C('incoterm', 'Incoterms'), M('rev', 'Revenue charges'), M('cost', 'Cost charges'), C('master', 'Master'), C('shipper', 'Shipper'), C('consignee', 'Consignee'), C('lane', 'Trade lane'), C('carrier', 'Carrier'), C('vessel', 'Vessel / flight'), C('etd', 'ETD', 'date'), C('eta', 'ETA', 'date'), N('teu', 'TEU'), N('weight', 'Weight'), C('state', 'Status')],
      rows: unfold(inGroups(ds, key).sort((a, b) => a.name.localeCompare(b.name)), total, d => ({ ...total([d]), label: d.ref, hbl: d.hblNo || d.hawbNo || d.lrNo, date: d.date, customer: nm(d.customer), company: d.company?.name, importType: d.importType?.name || d.importType, incoterm: d.incoterm?.name, master: d.master?.name, shipper: nm(d.shipper), consignee: nm(d.consignee), lane: lane(d), carrier: line(d)?.name, vessel: [d.vessel?.name || d.vessel, d.voyageNo].filter(Boolean).join(' ') || d.flightNo, etd: d.etd, eta: d.eta, state: d.state, open: at('house', d) })) }
  },
  // Pending BL: no number yet, or the shipment has not reached the step that issues it. Pending supplier invoice: nothing billed yet, or a cost without a bill.
  async shipmentDocumentAnalysis(p) {
    const n = new Map((await db.collection('files').aggregate([{ $match: { model: 'house' } }, { $group: { _id: '$id', n: { $sum: 1 } } }]).toArray()).map(x => [x._id, x.n])), early = ['Created', 'Booked', 'Confirmed']
    const total = g => ({ count: g.length, bls: g.filter(d => !(d.hblNo || d.hawbNo || d.lrNo) || early.includes(d.state)).length, bills: g.filter(d => !d.fin?.actCost || d.fin.unbilled > 0).length, files: sum(g, d => n.get(d._id) || 0) })
    return { cols: [C('label', 'Month / product / shipment'), N('count', 'Total shipment'), N('bls', 'Pending BLs'), N('bills', 'Pending supplier invoices'), N('files', 'Attached files'), C('customer', 'Customer'), C('state', 'Status'), C('bl', 'BL number'), C('decl', 'Customs declaration'), C('ins', 'Insurance policy')],
      rows: inGroups(await inPeriod('house', p), MONTH).sort((a, b) => a.name.localeCompare(b.name)).flatMap(({ name, g }) => [{ label: name, head: true, ...total(g) }, ...inGroups(g, PRODUCT).sort((a, b) => a.name.localeCompare(b.name)).flatMap(x => [{ label: x.name, under: name, level: 1, head: true, shut: true, ...total(x.g) }, ...x.g.map(d => ({ ...total([d]), level: 2, label: d.ref, customer: nm(d.customer), state: d.state, bl: d.hblNo || d.hawbNo || d.lrNo || 'Missing', decl: d.customRequired ? d.declarationNumber || 'Missing' : 'Not required', ins: d.isInsured ? d.policyNumber || 'Missing' : 'Not insured', open: at('house', d) }))])]) }
  },
  async pendingCarrierInvoiceReport(p) {
    const total = g => ({ count: g.length, amount: sum(g, x => x.c.amount) }), gs = inGroups((await chargesIn(p, 'cost')).filter(x => !x.c.bill), x => nm(line(x.d))).sort((a, b) => total(b.g).amount - total(a.g).amount)
    return { cols: [C('label', 'Carrier / shipment'), C('charge', 'Charge'), C('vendor', 'Creditor'), C('date', 'Shipment date', 'date'), N('count', 'Charges'), M('amount', 'Unbilled cost')], rows: unfold(gs, total, ({ c, d }) => ({ label: d.ref, charge: c.description, vendor: nm(c.partner), date: d.date, count: 1, amount: c.amount, open: at(d.k, d) })) }
  },
  shipmentWithoutContainerNumber: missing(d => ['FCL', 'ULD'].includes(d.cargoType) && !(d.containers || []).some(c => c.number)), shipmentWithoutCostCharges: missing(d => !d.fin?.estCost), shipmentWithoutRevenueCharges: missing(d => !d.fin?.estRev),
  async accountingWithoutShipment(p) {
    const none = { house: null, master: null, job: null }, [i, b] = await Promise.all([inPeriod('proforma', p, { ...none, state: { $ne: 'Cancel' } }), p.f.customer ? [] : inPeriod('bill', p, { ...none, state: { $ne: 'Cancelled' } })]), total = g => ({ count: g.length, total: sum(g, x => sg(x.d) * x.d.total) })
    return { cols: [C('label', 'Partner / document'), C('kind', 'Document'), C('date', 'Date', 'date'), N('count', 'Documents'), M('total', 'Total'), C('state', 'Status')], rows: unfold(inGroups([...i.map(d => ({ k: 'proforma', d })), ...b.map(d => ({ k: 'bill', d }))], x => `${nm(x.d.customer || x.d.vendor)} (${x.k === 'bill' ? 'payable' : 'receivable'})`).sort((x, y) => x.name.localeCompare(y.name)), total, x => ({ label: x.d.ref, kind: x.d.moveType, date: x.d.date, ...total([x]), state: x.d.state, open: at(x.k, x.d) })) }
  },

  // ---------- operations ----------
  async jobCloseReport(p) {
    const ds = (await Promise.all(['house', 'master', 'job'].map(async k => (k === 'job' && p.f.transportMode ? [] : await inPeriod(k, k === 'master' ? { ...p, f: { transportMode: p.f.transportMode } } : p)).map(d => ({ ...d, k }))))).flat().filter(d => d.k !== 'master' || !(p.f.customer || p.f.salesAgent))
    return { cols: [C('ref', 'Job'), C('date', 'Date', 'date'), C('customer', 'Customer'), C('state', 'Status'), N('uninvoiced', 'Revenue not invoiced'), N('unbilled', 'Cost not billed'), N('toApprove', 'To approve'), N('notInvoiced', 'Approved, not invoiced'), N('toPost', 'Bills to post'), M('margin', 'Actual margin'), C('closedOn', 'Closed on', 'date'), C('ready', 'Ready to close')], rows: ds.map(d => { const f = d.fin || {}, open = ['uninvoiced', 'unbilled', 'toApprove', 'notInvoiced', 'toPost'].some(x => f[x]); return { ref: d.ref, date: d.date, customer: d.customer?.name, state: d.state, ...Object.fromEntries(['uninvoiced', 'unbilled', 'toApprove', 'notInvoiced', 'toPost'].map(x => [x, f[x] || 0])), margin: round(num(f.actRev) - num(f.actCost)), closedOn: d.closedOn, ready: d.state === 'Job Close' ? (open ? 'Closed with open billing' : 'Closed') : !f.charges ? 'No charges' : open ? 'No' : 'Yes', open: at(d.k, d) } }) }
  },
  async lateMilestoneReport(p) {
    const ds = (await Promise.all(['house', 'master', 'job'].map(async k => ((k === 'job' && p.f.transportMode) || (k === 'master' && p.f.customer) ? [] : await inPeriod(k, p, { state: { $nin: ['Cancelled', 'Job Close'] } })).map(d => ({ ...d, k }))))).flat(), t = today()
    return { cols: [C('ref', 'Job'), C('customer', 'Customer'), C('event', 'Milestone'), C('owner', 'Owner'), C('due', 'Due', 'date'), N('late', 'Days late'), C('state', 'Status')], rows: ds.flatMap(d => (d.milestones || []).filter(m => m.due && !m.adt && m.due < t).map(m => ({ ref: d.ref, customer: d.customer?.name, event: m.event, owner: nm(m.owner), due: m.due, late: Math.round((Date.parse(t) - Date.parse(m.due)) / 864e5), state: d.state, open: at(d.k, d) }))).sort(desc('late')), noTotal: true }
  },
  async warehouseStockReport(p) {
    const ds = await all('storage', { date: { $lte: p.to }, ...narrow('storage', p.f), $or: [{ releasedOn: null }, { releasedOn: { $gt: p.to } }] }), cap = new Map((await all('warehouse')).map(w => [w._id, w]))
    return { asOf: true, cols: [C('warehouse', 'Warehouse'), C('bin', 'Bin'), C('name', 'Cargo'), C('customer', 'Customer'), C('house', 'Shipment'), C('date', 'Received', 'date'), N('days', 'Days in store'), N('packs', 'Packages'), N('weight', 'Weight (kg)'), N('volume', 'Volume (m³)')], rows: ds.map(d => ({ warehouse: nm(d.warehouse), bin: d.bin, name: d.name, customer: nm(d.customer), house: d.house?.name, date: d.date, days: Math.round((Date.parse(p.to) - Date.parse(d.date)) / 864e5), packs: d.packs, weight: d.weight, volume: d.volume, open: at('storage', d) })), noTotalOf: ['days'], note: group(ds.filter(d => cap.get(d.warehouse?.id)?.capacity), d => d.warehouse.id, g => ({ v: sum(g, d => d.volume) })).map(g => `${cap.get(g.name).name}: ${pct(g.v, cap.get(g.name).capacity)}% of ${cap.get(g.name).capacity} m³ used`).join('. ') || undefined }
  },
  async dangerousGoodsReport(p) { return { cols: [C('ref', 'Shipment'), C('customer', 'Customer'), C('mode', 'Mode'), C('number', 'Container / package'), C('un', 'UN number'), C('name', 'Proper shipping name'), C('cls', 'Class'), C('pg', 'Packing group'), N('packs', 'Packages'), N('weight', 'Weight (kg)'), C('state', 'Status')], rows: (await inPeriod('house', p)).flatMap(d => (d.dangerous?.length ? d.dangerous : d.isHaz ? [{ unNo: d.unNo, name: d.hazRemark, hazClass: d.hazClass, packs: d.packs, weight: d.grossWeight }] : []).map(x => ({ ref: d.ref, customer: nm(d.customer), mode: listLabel('mode', d.transportMode), number: x.number, un: x.unNo, name: x.name, cls: x.hazClass?.name || x.hazClass, pg: x.packingGroup, packs: x.packs, weight: x.weight, state: d.state, open: at('house', d) }))) } },
  async carbonEmissionReport(p) { const ds = await inPeriod('house', p), n = ds.filter(d => !d.carbonEmission).length; return { cols: [C('ref', 'Shipment'), C('customer', 'Customer'), C('mode', 'Mode'), C('lane', 'Trade lane'), N('weight', 'Weight (kg)'), N('co2', 'CO2e (kg)'), N('per', 'kg CO2e per tonne')], rows: ds.filter(d => d.carbonEmission).map(d => ({ ref: d.ref, customer: nm(d.customer), mode: listLabel('mode', d.transportMode), lane: lane(d), weight: d.grossWeight, co2: d.carbonEmission, per: d.grossWeight ? round(d.carbonEmission / d.grossWeight * 1000) : 0, open: at('house', d) })), noTotalOf: ['per'], note: `Estimates from distance and average factors.${n ? ` ${n} shipments have no estimate yet: use Estimate CO2 on the shipment.` : ''}` } },

  // ---------- sales ----------
  async wonAndLostReport(p) {
    const [o, q] = await Promise.all([inPeriod('opportunity', p, { state: 'Closed' }), inPeriod('quote', p, { state: { $in: ['Accepted', 'Rejected'] } })])
    return { cols: [C('kind', 'Document'), C('ref', 'Number'), C('date', 'Date', 'date'), C('customer', 'Customer'), C('agent', 'Sales agent'), C('outcome', 'Outcome'), C('reason', 'Reason'), M('value', 'Quoted revenue')], rows: [...o.map(d => ({ kind: 'Opportunity', ref: d.ref, date: d.closedOn || d.date, customer: nm(d.customer), agent: nm(d.salesAgent), outcome: d.outcome, reason: d.lostReason, value: null, open: at('opportunity', d) })), ...q.map(d => ({ kind: 'Quote', ref: d.ref, date: d.date, customer: nm(d.customer), agent: nm(d.salesAgent), outcome: d.state === 'Accepted' ? 'Won' : 'Lost', reason: [d.lostReason, d.rejectReason].filter(Boolean).join('. '), value: d.totals?.revenue, open: at('quote', d) }))] }
  },
  async vendorRateResponseReport(p) { return { cols: [C('name', 'Vendor'), N('count', 'Requests'), N('done', 'Answered'), N('waiting', 'Waiting'), N('late', 'Overdue'), N('no', 'Cancelled'), N('reminders', 'Reminders'), N('rate', 'Answered %')], rows: group(await inPeriod('rateRequest', p, {}), d => nm(d.agent), g => { const n = (...s) => g.filter(d => s.includes(d.state)).length, done = n('Done', 'Renegotiate Rejected'); return { count: g.length, done, waiting: n('Draft', 'Renegotiate'), late: g.filter(d => ['Draft', 'Renegotiate'].includes(d.state) && d.dueDate && d.dueDate < today()).length, no: n('Cancelled'), reminders: sum(g, d => d.reminders), rate: pct(done, g.length) } }).sort(desc('count')), noTotalOf: ['rate'] } },

  // ---------- accounting ----------
  async operationVsAccountingReport(p) {
    const ds = await ships(p), key = d => { const k = ['house', 'job'].find(x => d[x]); return k && k + d[k].id }, [i, b] = (await Promise.all([all('proforma', { booked: true }), all('bill', { booked: true })])).map(x => Map.groupBy(x, key)), of = (m, d) => sum(m.get(d.k + d._id) || [], x => sg(x) * x.untaxed)
    return { cols: [C('ref', 'Job'), C('customer', 'Customer'), C('state', 'Status'), M('rev', 'Operations revenue'), M('arev', 'Accounting revenue'), M('drev', 'Difference'), M('cost', 'Operations cost'), M('acost', 'Accounting cost'), M('dcost', 'Difference')], rows: ds.map(d => { const rev = num(d.fin?.estRev), cost = num(d.fin?.estCost), arev = of(i, d), acost = of(b, d); return { ref: d.ref, customer: nm(d.customer), state: d.state, rev, arev, drev: round(rev - arev), cost, acost, dcost: round(cost - acost), open: at(d.k, d) } }) }
  },
  async creditLimitReport(p) {
    const [orgs, docs, charges] = await Promise.all([all('org', { partyTypes: 'Customer', ...(p.f.customer ? { _id: p.f.customer } : {}) }), all('proforma', { booked: true, due: { $gt: 0 } }), all('charge', { kind: 'revenue', proforma: null })]), due = Map.groupBy(docs, d => d.customer?.id), open = Map.groupBy(charges, c => c.partner?.id)
    return { asOf: true, cols: [C('name', 'Customer'), M('limit', 'Credit limit'), N('days', 'Credit days'), M('owed', 'Unpaid invoices'), M('open_', 'Not invoiced yet'), M('left', 'Credit left'), N('used', 'Used %'), C('oldest', 'Oldest unpaid', 'date'), C('status', 'Status')], rows: orgs.map(o => { const g = due.get(o._id) || [], owed = sum(g, d => sg(d) * d.due), open_ = sum(open.get(o._id) || [], c => c.amount), limit = num(o.creditLimit), used = round(owed + open_), oldest = g.filter(d => sg(d) > 0).map(d => d.date).sort()[0]; return { name: o.name, limit, days: o.creditDays, owed, open_, left: limit ? round(limit - used) : null, used: pct(used, limit), oldest, status: o.creditHold ? 'On hold' : limit && used > limit ? 'Over limit' : o.creditDays && oldest && oldest < addDays(today(), -o.creditDays) ? 'Payment late' : 'Fine', open: at('org', o) } }).sort(desc('used')), noTotalOf: ['days', 'used', 'left'] }
  },
  async wipReport(p) { // booked amounts on jobs that were still open on the last day
    const jobs = (await Promise.all(['house', 'master', 'job'].map(async k => (k === 'master' && p.f.customer ? [] : await all(k, { state: { $ne: 'Cancelled' }, ...own(p.company), ...narrow(k, p.f), $or: [{ closedOn: null }, { closedOn: { $gt: p.to } }] })).map(d => [k + d._id, { ...d, k }])))).flat(), key = d => { const k = ['house', 'master', 'job'].find(x => d[x]); return k && k + d[k].id }, [i, b] = (await Promise.all([all('proforma', { booked: true, date: { $lte: p.to } }), all('bill', { booked: true, date: { $lte: p.to } })])).map(x => Map.groupBy(x, key)), of = (m, k) => sum(m.get(k) || [], x => sg(x) * x.untaxed)
    return { asOf: true, cols: [C('ref', 'Job'), C('date', 'Date', 'date'), C('customer', 'Customer'), C('state', 'Status'), M('wip', 'Cost in progress'), M('deferred', 'Revenue in progress'), M('net', 'Net')], rows: jobs.map(([k, d]) => { const wip = of(b, k), deferred = of(i, k); return { ref: d.ref, date: d.date, customer: d.customer?.name, state: d.state, wip, deferred, net: round(deferred - wip), open: at(d.k, d) } }).filter(r => r.wip || r.deferred), note: await setting('wipAccounting') === 'Yes' ? 'These amounts are on the balance sheet until the job is closed.' : 'WIP accounting is off, so these amounts are already in profit and loss. Turn it on under Accounting, Settings.' }
  },
  async cashFlowStatement(p) { // money moved between own accounts is neither received nor paid
    const es = (await journal(p.to, p.company)).filter(e => e.cash), cur = es.filter(e => e.date >= p.from), open = net(es.filter(e => e.date < p.from)), rows = [{ label: 'Cash at the start', head: true, balance: open }]
    for (const [title, keep] of [['Received', e => e.debit], ['Paid', e => e.credit]]) { const g = cur.filter(e => keep(e) && e.flow !== 'Transfers');  rows.push({ label: title, head: true, balance: net(g) }, ...group(g, e => e.flow || 'Other', x => ({ balance: net(x) })).sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance)).map(r => ({ label: r.name, balance: r.balance, level: 1 }))) }
    rows.push({ label: 'Net change in cash', head: true, balance: net(cur) }, { label: 'Cash at the end', head: true, balance: round(open + net(cur)) }); return { cols: [C('label', 'Cash flow'), M('balance', 'Amount')], rows, noTotal: true }
  },
  async unrealizedGainOrLoss(p) {
    const rates = new Map((await all('currency')).map(c => [c._id, c])), rows = []
    for (const [k, s] of [['proforma', 1], ['bill', -1]]) for (const { k: kind, d, who, due } of await openDocs(k, p)) { const cur = rates.get(d.currency?.id), then = num(d.lines?.[0]?.exRate) || 1, now = cur && 1 / rateOn(cur, p.to); if (kind === 'payment' || !cur || cur.code === 'USD' || then === 1) continue; const foreign = round(due / then), value = round(foreign * now); rows.push({ ref: d.ref, who, date: d.date, cur: cur.code, foreign, then: +then.toFixed(6), now: +now.toFixed(6), booked: due, value, gain: round(s * (value - due)), open: at(k, d) }) }
    return { asOf: true, cols: [C('ref', 'Document'), C('who', 'Partner'), C('date', 'Date', 'date'), C('cur', 'Currency'), N('foreign', 'Open amount'), N('then', 'Booked rate'), N('now', 'Rate now'), M('booked', 'Booked value'), M('value', 'Value now'), M('gain', 'Gain or loss')], rows, noTotalOf: ['foreign', 'then', 'now'], note: 'Open invoices and bills in another currency, valued at the rate of the last day. Rates are under Accounting, Currencies.' }
  },
  async cassExceptionsReport(p) { return { cols: [C('ref', 'Statement'), C('airline', 'Airline'), C('awb', 'Air waybill'), C('master', 'Master shipment'), M('amount', 'Airline amount'), M('ours', 'Our cost'), M('diff', 'Difference'), C('result', 'Result')], rows: (await inPeriod('cass', p, {})).flatMap(d => (d.awbs || []).filter(a => a.result !== 'Matched').map(a => ({ ref: d.ref, airline: nm(d.airline), awb: a.number, master: a.master?.name, amount: a.amount, ours: a.ours, diff: a.diff, result: a.result, open: at('cass', d) }))) } },
  async awbStockReport(p) { return { asOf: true, cols: [C('airline', 'Airline'), C('range', 'Numbers'), C('customer', 'Kept for'), N('count', 'Numbers in stock'), N('used', 'Used'), N('free', 'Free'), C('last', 'Last used on', 'date'), C('by', 'Last used by'), C('state', 'Status')], rows: (await all('mawbStock', narrow('mawbStock', p.f))).map(s => { const used = (s.numbers || []).filter(n => n.status === 'Used'), last = used.toSorted((a, b) => String(b.usedOn || '').localeCompare(String(a.usedOn || '')))[0]; return { airline: nm(s.airline), range: s.range || s.name, customer: s.customer?.name, count: s.numbers?.length || 0, used: used.length, free: (s.numbers || []).filter(n => n.status === 'Free').length, last: last?.usedOn, by: last?.usedBy, state: s.state, open: at('mawbStock', s) } }) } },

  // ---------- country reports ----------
  async gstReport(p) { return { cols: [C('ref', 'Invoice'), C('date', 'Date', 'date'), C('customer', 'Customer'), C('gstin', 'GST number'), C('place', 'Place of supply'), C('kind', 'Tax type'), M('taxable', 'Taxable value'), M('cgst', 'CGST'), M('sgst', 'SGST'), M('igst', 'IGST'), M('total', 'Total')], rows: await (async () => { const orgs = new Map((await all('org')).map(o => [o._id, o])); return (await inPeriod('proforma', p, { booked: true, gstTax: { $nin: [null, ''] } })).map(d => { const s = sg(d); return { ref: d.invoiceNo || d.ref, date: d.date, customer: nm(d.customer), gstin: orgs.get(d.customer?.id)?.vat, place: d.placeOfSupply?.name || (d.gstTax === 'Zero-rated export' ? 'Outside India' : null), kind: d.gstTax, taxable: s * d.untaxed, cgst: s * num(d.cgst), sgst: s * num(d.sgst), igst: s * num(d.igst), total: s * d.total, open: at('proforma', d) } }) })() } },
  async tdsReport(p) { return { cols: [C('ref', 'Bill'), C('date', 'Date', 'date'), C('vendor', 'Vendor'), M('base', 'Taxable value'), N('rate', 'TDS %'), M('tds', 'TDS withheld'), M('paid', 'To pay the vendor')], rows: (await inPeriod('bill', p, { booked: true, tdsRate: { $gt: 0 } })).map(d => ({ ref: d.ref, date: d.date, vendor: nm(d.vendor), base: d.untaxed, rate: d.tdsRate, tds: d.tdsTotal, paid: round(d.total - d.tdsTotal), open: at('bill', d) })), noTotalOf: ['rate'] } },
  async eInvoiceReport(p) { return { cols: [C('no', 'Invoice'), C('date', 'Date', 'date'), C('customer', 'Customer'), C('country', 'Country'), M('total', 'Total'), C('status', 'E-invoice'), C('ref', 'Reference'), C('sent', 'Sent', 'date')], rows: (await inPeriod('proforma', p, { eCountry: { $nin: [null, ''] } })).map(d => ({ no: d.invoiceNo || d.ref, date: d.invoicedOn || d.date, customer: nm(d.customer), country: d.eCountry, total: sg(d) * d.total, status: d.eStatus || 'Not sent', ref: d.eRef, sent: d.eSentOn?.slice(0, 10), open: at('proforma', d) })) } },
  async scheduleIiiBalanceSheet(p) {
    const prev = addDays(p.from, -1), all_ = await journal(p.to, p.company), at_ = d => all_.filter(e => e.date <= d), cols = [at_(p.to), at_(prev)], rows = [], v = (f, s) => cols.map(es => round(s * net(es.filter(f)))), add = (label, [balance, before], more) => rows.push({ label, balance, before, ...more }), plus = (...a) => a.reduce((x, y) => [round(x[0] + y[0]), round(x[1] + y[1])])
    const capital = v(e => e.type === 'Equity', -1), surplus = v(e => ['Income', 'Cost of Revenue', 'Expense'].includes(e.type), -1), trade = v(e => e.code === '2000', -1), others = v(e => e.type === 'Liability' && e.code !== '2000', -1), rec = v(e => e.code === '1100', 1), cash = v(e => e.cash, 1), rest = v(e => e.type === 'Asset' && !e.cash && e.code !== '1100', 1)
    add('I. Equity and liabilities', plus(capital, surplus, trade, others), { head: true }); add('Share capital', capital, { level: 1 }); add('Reserves and surplus', surplus, { level: 1 }); add('Trade payables', trade, { level: 1 }); add('Other current liabilities', others, { level: 1 })
    add('II. Assets', plus(rec, cash, rest), { head: true }); add('Trade receivables', rec, { level: 1 }); add('Cash and cash equivalents', cash, { level: 1 }); add('Other current assets', rest, { level: 1 })
    return { cols: [C('label', 'Particulars'), M('balance', `As at ${p.to}`), M('before', `As at ${prev}`)], rows, noTotal: true }
  },
  async scheduleIiiProfitLoss(p) {
    const es = await journal(p.to, p.company), cols = [[p.from, p.to], [yearBefore(p.from), yearBefore(p.to)]].map(([a, b]) => es.filter(e => e.date >= a && e.date <= b)), rows = [], v = (f, s) => cols.map(c => round(s * net(c.filter(f)))), add = (label, [balance, before], more) => rows.push({ label, balance, before, ...more }), mix = (a, b, s = 1) => [round(a[0] + s * b[0]), round(a[1] + s * b[1])]
    const main = e => e.code === '4000' || (e.type === 'Income' && e.k === 'proforma'), rev = v(main, -1), other = v(e => e.type === 'Income' && !main(e), -1), cost = v(e => e.type === 'Cost of Revenue', 1), exp = v(e => e.type === 'Expense', 1), inc = mix(rev, other), out = mix(cost, exp)
    add('I. Revenue from operations', rev, { level: 1 }); add('II. Other income', other, { level: 1 }); add('III. Total income', inc, { head: true }); add('Cost of services', cost, { level: 1 }); add('Other expenses', exp, { level: 1 }); add('IV. Total expenses', out, { head: true }); add('V. Profit before tax', mix(inc, out, -1), { head: true })
    return { cols: [C('label', 'Particulars'), M('balance', `${p.from} to ${p.to}`), M('before', 'Same period, year before')], rows, noTotal: true, note: 'Income tax is not calculated here.' }
  },
}
// The price of a product from the rules of a price list: a rule for the product beats one for its category, which beats one for everything; then the highest quantity step counts.
export function priceOf(item, rules, qty, day, strict = false) {
  const fit = (rules || []).filter(r => r.by && (!r.charge || r.charge.id === item._id || r.charge.id === item.variantOf?.id) && (!r.category || r.category.id === item.category?.id) && num(qty) >= num(r.minQty) && (!r.from || r.from <= day) && (!r.to || r.to >= day))
  const rank = r => (r.charge?.id === item._id ? 4 : r.charge ? 3 : r.category ? 2 : 1), r = fit.sort((a, b) => rank(b) - rank(a) || num(b.minQty) - num(a.minQty))[0]; if (!r) return strict ? null : num(item.sell)
  if (r.by === 'Fixed Price') return round(num(r.value)); if (r.by === 'Discount %') return round(num(item.sell) * (1 - num(r.value) / 100)); return num(r.value) < 100 ? round(num(item.buy) / (1 - num(r.value) / 100)) : num(item.sell)
}
// Units of a currency per US dollar on a day: the newest dated rate, else the current one.
export const rateOn = (c, day) => (c.useFixed && num(c.fixedRate)) || num(c.rates?.filter(r => r.date && r.date <= day).sort((a, b) => b.date.localeCompare(a.date))[0]?.rate) || num(c.rate) || 1
const DATE = /^\d{4}-\d\d-\d\d$/
const period = ({ from, to, partner, company }) => { const p = { from: DATE.test(from) ? from : today().slice(0, 4) + '-01-01', to: DATE.test(to) ? to : today(), partner: Number(partner) || null, company: few(company), f: {} }; if (p.from > p.to) throw new Fail('The start date is after the end date'); return p }
export async function report(key, query) {
  if (!Object.hasOwn(REPORTS, key)) throw new Fail('Unknown report', 404)
  const p = period(query)
  for (const f of REPORT_PARAMS[key] || []) {
    const v = query[f.key]; if (v === undefined || v === null || v === '') continue
    if (f.type === 'sel' ? !listEntries(f.opt).some(([k]) => k === v) : !Number.isFinite(Number(v))) throw new Fail(`${f.label}: that is not an option`)
    p.f[f.key] = f.type === 'sel' ? v : Number(v)
  }
  const r = await REPORTS[key](p)
  if (p.f.reportType === 'Summary') r.rows = r.rows.filter(x => !x.level).map(({ head, shut, ...x }) => x)
  if (p.f.reportType === 'Detail') r.rows = r.rows.map(x => (x.shut ? { ...x, shut: false } : x))
  if (p.f.viewCurrency) { // show the same report in another currency, at the rate of the last day
    const c = await col('currency').findOne({ _id: p.f.viewCurrency }); if (!c) throw new Fail('That currency was not found')
    const rate = rateOn(c, p.to), money = r.cols.filter(x => x.type === 'money').map(x => x.key); r.rows = r.rows.map(x => ({ ...x, ...Object.fromEntries(money.filter(m => typeof x[m] === 'number').map(m => [m, round(x[m] * rate)])) })); r.note = [r.note, `Amounts in ${c.code || c.name}, ${rate} per US dollar.`].filter(Boolean).join(' ')
  }
  const totals = r.noTotal || !r.rows.length ? null : Object.fromEntries(r.cols.filter(c => ['money', 'num'].includes(c.type) && !/Pct$|%/.test(c.key + c.label) && !r.noTotalOf?.includes(c.key)).map(c => [c.key, sum(r.rows.filter(x => !x.level), x => x[c.key])]))
  return { title: REPORT_LABELS[key], ...p, ...r, totals, saved: SAVED_REPORTS.has(key), partnerFilter: /ledger|statement|due|aged|balanceConf|profitLoss/i.test(key) }
}
// ---------- target vs actual ----------
// With a month: what the monthly target lines say for it. Without: each target as a whole.
export async function targets(company, month) {
  const ts = (await all('target', own(company))).filter(t => !month || t.months?.some(l => l.period === month)), got = await Promise.all(ts.map(async t => (await (month ? targetActual(t, [month]) : targetActual(t, ['all'], () => [t.from || '0000', t.to || '9999'])))[0]))
  return ts.map((t, i) => ({ name: nm(t.agent), period: month || `${t.from || ''} to ${t.to || ''}`, open: at('target', t), target: Object.fromEntries(Object.keys(got[i]).map(k => [k, num(month ? t.months.find(l => l.period === month && l.param === k)?.value : t[k])])), actual: got[i] }))
}

// ---------- action centre and process bar ----------
export async function actionCentre(user, company) {
  const lists = await Promise.all(WORKLISTS.map(async ([group, title, k, name, late]) => ({ group, title, late: !!late, open: `m/${k}?f=${encodeURIComponent(name)}`, count: await col(k).countDocuments(buildQuery(MODELS[k], { named: [name], company }, user)) })))
  const [activities, approvals] = await Promise.all([col('activity').find({ 'assignedTo.id': user._id, state: 'Open' }).sort({ dueDate: 1 }).limit(20).toArray(), col('quote').find({ 'approver.id': user._id, state: 'To Approve' }).limit(20).toArray()])
  return { lists, activities: activities.map(a => ({ name: a.name, type: a.type, due: a.dueDate, doc: a.docLabel, open: a.docModel ? `m/${a.docModel}/${a.docId}` : at('activity', a) })), approvals: approvals.map(q => ({ name: q.ref, who: nm(q.customer), amount: q.totals?.revenue, open: at('quote', q) })) }
}
// Every document that belongs to the same piece of work, from lead to payment.
export async function flow(k, id) {
  const d = await col(k).findOne({ _id: Number(id) }); if (!d) throw new Fail('This record does not exist or was deleted', 404)
  const got = { lead: new Map(), opportunity: new Map(), rateRequest: new Map(), quote: new Map(), house: new Map(), job: new Map(), master: new Map(), proforma: new Map(), bill: new Map(), payment: new Map() }; if (!got[k]) return { steps: [] }
  const put = (kind, docs) => docs.forEach(x => x && got[kind].set(x._id, x)), one = async (kind, ref) => ref && put(kind, [await col(kind).findOne({ _id: ref.id })]), by = async (kind, where) => put(kind, await col(kind).find(where).limit(12).toArray()), ids = kind => ({ $in: [...got[kind].keys()] })
  put(k, [d])
  if (k === 'payment') for (const a of d.allocations || []) { await one('proforma', a.proforma); await one('bill', a.bill) }
  for (const x of [...got.proforma.values(), ...got.bill.values()]) for (const s of ['house', 'job', 'master']) await one(s, x[s])
  if (k === 'master') await by('house', { 'master.id': d._id })
  for (const x of [...got.house.values(), ...got.job.values(), ...got.rateRequest.values()]) await one('quote', x.quote) // up to the start
  for (const x of [...got.quote.values(), ...got.rateRequest.values()]) await one('opportunity', x.opportunity)
  for (const x of got.opportunity.values()) await one('lead', x.lead)
  if (k === 'lead') await by('opportunity', { 'lead.id': d._id }) // and down to the end
  if (['lead', 'opportunity'].includes(k)) await by('quote', { 'opportunity.id': ids('opportunity') })
  if (['lead', 'opportunity', 'quote'].includes(k)) for (const s of ['house', 'job']) await by(s, { 'quote.id': ids('quote') })
  await by('rateRequest', { $or: [{ 'quote.id': ids('quote') }, { 'opportunity.id': ids('opportunity') }] }); for (const x of got.house.values()) await one('master', x.master)
  if (!['proforma', 'bill', 'payment'].includes(k)) for (const s of ['proforma', 'bill']) await by(s, { $or: [{ 'house.id': ids('house') }, { 'job.id': ids('job') }, ...(k === 'master' ? [{ 'master.id': d._id }] : [])] })
  if (k !== 'payment') await by('payment', { state: 'Posted', $or: [{ 'allocations.proforma.id': ids('proforma') }, { 'allocations.bill.id': ids('bill') }] })
  const isJob = got.job.size > 0, STEPS = [['Lead', 'lead'], ['Opportunity', 'opportunity'], ['Vendor rates', 'rateRequest'], ['Quote', 'quote'], [isJob ? 'Service job' : 'House shipment', isJob ? 'job' : 'house'], ...(isJob ? [] : [['Master shipment', 'master']]), ['Customer invoice', 'proforma'], ['Vendor bill', 'bill'], ['Payment', 'payment']]
  // Carrier pages open with this shipment filled in: {from} {to} {date} {number} in the address.
  const cid = (d.shippingLine || d.airline || d.carrier)?.id, c = cid && await col('carrier').findOne({ _id: cid }), code = async p => (p && (await col('port').findOne({ _id: p.id }))?.code) || '', fill = c && { from: await code(d.originPort), to: await code(d.destinationPort), date: d.etd || d.date || '', number: d.mbl || d.hblNo || d.hawbNo || d.containers?.[0]?.number || d.ref || '' }
  const links = c ? [['Book', c.bookingUrl], ['Rates', c.rateUrl], ['Track', c.trackingUrl]].filter(x => /^https?:\/\//.test(x[1] || '')).map(([l, u]) => ({ label: `${l} at ${c.name}`, url: u.replace(/\{(\w+)\}/g, (_, x) => encodeURIComponent(String(fill[x] ?? '').slice(0, 40))) })) : []
  return { links, steps: STEPS.map(([label, kind]) => ({ label, kind, here: kind === k, docs: [...got[kind].values()].map(x => ({ id: x._id, name: x.invoiceNo || x.ref || x.display, state: x.state, here: kind === k && x._id === d._id, open: at(kind, x) })) })) }
}
