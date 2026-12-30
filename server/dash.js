// The four dashboards. Each card says how it splits its records and which query finds the records of one row,
// so the list behind View always holds exactly what the row counted.
import { col, nextId } from './db.js'
import { DASHBOARDS, MODELS, listLabel } from '../shared/schema.js'
import { Fail, anywhere, buildQuery, condition, num, round, today, tokens } from './core.js'

const NA = 'Not Available', NONE = { $in: [null, ''] }, sum = (a, f) => round(a.reduce((s, d) => s + num(f(d)), 0))
const LIVE = { is: d => d.state !== 'Cancelled', where: { state: { $ne: 'Cancelled' } } }, EVERY = { is: () => true, where: {} }
const line = d => d.shippingLine?.id ?? d.airline?.id ?? null, BOOKED = { is: d => LIVE.is(d) && line(d) !== null, where: { ...LIVE.where, $or: [{ 'shippingLine.id': { $ne: null } }, { 'airline.id': { $ne: null } }] } }

// ---------- ways to split ----------
const id = k => { if (k === '') return null; const n = Number(k); if (!Number.isInteger(n)) throw new Fail('Unknown dashboard row'); return n }
const rel = (f, name = v => v.name) => ({ by: d => d[f]?.id ?? null, name: (k, d, x) => name(d[f], x), where: k => ({ [f + '.id']: id(k) }) })
const sel = (f, opt) => ({ by: d => d[f] || null, name: k => (opt ? listLabel(opt, k) : k), where: k => ({ [f]: k || NONE }) })
const place = v => v.name.replace(/ \([A-Z0-9]{3,6}\)$/, '') // the name without the code that links carry
const port = (v, x) => { const p = x.port.get(v.id); return p ? `${p.name} - [${[p.country?.name, p.code].filter(Boolean).join(' - ')}]` : v.name }
const code = (v, x) => (v ? x.port.get(v.id)?.code || v.name : '...')
const lane = (name, blank) => ({ blank, by: d => (blank || (d.originPort && d.destinationPort) ? `${d.originPort?.id ?? ''}|${d.destinationPort?.id ?? ''}` : null), name: (_, d, x) => name(d, x), where: k => { const [a, b] = k.split('|'); return { 'originPort.id': id(a), 'destinationPort.id': id(b ?? '') } } })
// The stage a customer sees: asking vendors for rates is still a draft, or still a renegotiation.
const STAGE = { 'Vendor Rate Requested': 'Draft', 'Vendor Rate Submitted': 'Draft', 'Vendor Rate Renegotiate Requested': 'Renegotiate', 'Vendor Rate Renegotiate Submitted': 'Renegotiate' }, stageOf = d => STAGE[d.state] || d.state, statesOf = k => [k, ...Object.keys(STAGE).filter(s => STAGE[s] === k)]
const stage = { by: stageOf, name: k => k, where: k => ({ state: { $in: statesOf(k) } }) }
// A quote that has a shipment but is no longer Accepted (reopened, rejected later) has no outcome.
const LOST = ['Rejected', 'Expired']
const outcome = { keys: ['Converted as Booking', 'Lost', 'Pending'], by: d => (d.convertedTo ? (d.state === 'Accepted' ? 'Converted as Booking' : '') : LOST.includes(d.state) ? 'Lost' : 'Pending'), name: k => k, where: k => (k === 'Converted as Booking' ? { convertedTo: { $nin: [null, ''] }, state: 'Accepted' } : { convertedTo: NONE, state: { [k === 'Lost' ? '$in' : '$nin']: LOST } }) }
const country = { by: (d, x) => x.company.get(d.company?.id)?.country?.id ?? null, name: (_, d, x) => x.company.get(d.company.id).country.name, where: (k, x) => { const at = [...x.company.values()].filter(c => (c.country?.id ?? null) === id(k)).map(c => c._id); return { 'company.id': { $in: k === '' ? [...at, null] : at } } } }
const carrier = { by: line, name: (_, d) => (d.shippingLine?.id != null ? d.shippingLine : d.airline).name, where: k => ({ $or: [{ 'shippingLine.id': id(k) }, { 'shippingLine.id': null, 'airline.id': id(k) }] }) }
const transporter = { by: (d, x) => x.transporter.get(d._id)?.id ?? null, name: (_, d, x) => x.transporter.get(d._id).name, where: (k, x) => ({ _id: { $in: [...x.transporter].filter(([, t]) => t.id === id(k)).map(([m]) => m) } }) }
const ONBOARD = { 'Onboarding Form Received': 'ONBOARDING RECEIVED', 'Onboarding Form Sent': 'ONBOARDING SENT', Draft: 'DRAFT' }, onboard = { keys: Object.keys(ONBOARD), by: d => d.state, name: k => ONBOARD[k], where: k => ({ state: k }) }
const party = t => ({ is: d => !!d.partyTypes?.includes(t), where: { partyTypes: t } })

// ---------- numbers ----------
const count = g => [g.length], money = g => { const r = sum(g, d => d.fin?.estRev), c = sum(g, d => d.fin?.estCost); return [r, c, round(r - c), c ? round((r - c) / c * 100) : 0] } // margin % is on cost
const teus = g => [g.length, sum(g, d => d.teu)], ST = ['Renegotiate', 'To Approve', 'Approved', 'Sent', 'Expired', 'Cancelled', 'Pricing Team Approval', 'Accepted', 'Rejected']
const perState = g => { const n = ST.map(s => g.filter(d => stageOf(d) === s).length); return [...n, n.reduce((a, b) => a + b, 0)] }

// title, width in twelfths, charts, first heading(s), number headings, split. A blank value is a row "Not Available" unless `filled`.
const T = (key, title, w, charts, heads, cols, split, more = {}) => ({ key, title, w, charts, heads: [heads].flat(), cols, split, base: LIVE, make: cols.length > 1 ? teus : count, ...more })
const C = ['Count'], ST2 = ['Shipment', 'TEUs'], PB = ['pie', 'bar'], HP = ['hbar', 'pie'], S = { base: EVERY }, B = { base: BOOKED, sizes: true, filled: true }, CIRCLES = ['doughnut', 'pie', 'bar']
const CARDS = {
  quote: [
    T('user', 'Number of Quotes Per User', 4, ['bar'], 'Username', C, rel('salesAgent')),
    T('lane', 'Top 5 Trade-lane', 6, ['pie'], 'Tradelane', C, lane((d, x) => [`${port(d.originPort, x)} > ${port(d.destinationPort, x)}`]), { filled: true }),
    T('status', 'Number of Quotes by Status', 6, ['doughnut'], 'Status', C, stage, { order: MODELS.quote.states }),
    T('outcome', 'Quote Conversion Status', 6, ['bar'], 'Status', C, outcome),
    T('carrier', 'Quotes Per Carrier', 6, ['hbar'], 'Carrier', C, rel('carrier'), { filled: true }),
    T('country', 'Quotes Per Country', 6, ['hbar'], 'Country', C, country),
    T('mode', 'Quotes Per Transport Mode', 6, ['doughnut'], 'Transport', C, sel('transportMode', 'mode')),
    T('origin', 'Quotes Per Origin', 6, [], 'Origin', C, rel('originPort', port)),
    T('customer', 'Top 5 Customers', 12, [], 'Customer', [...ST, 'Total'], rel('customer'), { base: { is: d => ST.includes(stageOf(d)), where: { state: { $in: ST.flatMap(statesOf) } } }, make: perState, sizes: true, filled: true, by: ST.indexOf('Accepted') }),
  ],
  shipment: [
    T('customer', 'Profitability by Customers', 12, [], 'Customer', ['Revenue', 'Cost', 'Margin Amount', 'Margin %'], rel('customer'), { ...S, make: money, plain: true, abc: true }),
    T('agent', 'Shipments by Sales Agent', 4, ['bar'], 'Sales Agent', ['Shipment'], rel('salesAgent'), S),
    T('lane', 'Shipments by Trade-lanes', 4, [], ['Origin', 'Destination'], ST2, lane((d, x) => [code(d.originPort, x), code(d.destinationPort, x)], true), S),
    T('company', 'Shipment By Companies', 4, ['doughnut'], 'Companies', ['Shipment'], rel('company'), S),
    T('origin', 'Shipments Per Origin', 6, PB, 'Origin', ST2, rel('origin', place), S), T('destination', 'Shipments by Destination', 6, HP, 'Destination', ST2, rel('destination', place), S),
    T('pol', 'Shipments by POL', 6, PB, 'Origin', ST2, rel('originPort', port), S), T('pod', 'Shipments by POD', 6, HP, 'Destination', ST2, rel('destinationPort', port), S),
    T('type', 'Shipments by Import/Export', 4, PB, 'ShipmentType', ST2, sel('shipmentType', 'shipType'), S), T('mode', 'Transport Mode', 4, HP, 'Transport Mode', ST2, sel('transportMode', 'mode'), S), T('cargo', 'Cargo Type', 4, HP, 'Cargo', ST2, sel('cargoType', 'cargo'), S),
  ],
  booking: [
    T('carrier', 'Top 5 Carrier Booking', 8, CIRCLES, 'Carrier', C, carrier, B),
    T('user', 'Bookings Per User', 4, [], 'Username', C, rel('responsible', (v, x) => x.user.get(v.id)?.email || v.name), { base: BOOKED }),
    T('vessel', 'Top 5 Vessel Booking', 8, CIRCLES, 'Vessel', C, rel('vessel', (v, x) => { const p = x.vessel.get(v.id); return p?.code ? `[${p.code}] ${p.name}` : v.name }), B),
    T('transporter', 'Top 5 Transporter Booking', 12, [], 'Transporter', ['Total'], transporter, { sizes: true, filled: true }),
  ],
  onboarding: ['Customer', 'Vendor'].map(t => T(t.toLowerCase(), `${t} Onboarding Forms`, 6, [], 'Onboarding State', C, onboard, { base: party(t) })),
}
const tile = (label, value, w, type) => ({ tile: true, label, value, w, type })
const HEAD = {
  quote: ds => [tile('Total Quotes', ds.filter(LIVE.is).length, 2)],
  shipment: ds => { const [r, c, m, p] = money(ds); return [tile('Total Shipments', ds.length, 3), tile('Total TEU', sum(ds, d => d.teu), 3), tile('No of Carriers', new Set(ds.map(line).filter(x => x !== null)).size, 3), tile('Total Volume in m³', sum(ds, d => d.volume), 3), { heading: 'Shipment Profitability' }, tile('Revenue', r, 3, 'money'), tile('Cost', c, 3, 'money'), tile('Margin', m, 3, 'money'), tile('Margin %', p, 3)] },
  booking: ds => [tile('Total Bookings', ds.filter(BOOKED.is).length, 4)], onboarding: () => [],
}
const READ = ['state', 'company', 'salesAgent', 'responsible', 'customer', 'carrier', 'shippingLine', 'airline', 'vessel', 'convertedTo', 'transportMode', 'shipmentType', 'cargoType', 'origin', 'destination', 'originPort', 'destinationPort', 'teu', 'volume', 'fin', 'partyTypes']

// ---------- the search bar ----------
const spec = name => { if (!Object.hasOwn(DASHBOARDS, name)) throw new Fail('Unknown dashboard', 404); return DASHBOARDS[name] }
const list = (v, n = 40) => { if (v === undefined || v === null) return []; if (!Array.isArray(v) || v.length > n) throw new Fail('Unknown filter'); return v }
const iso = (y, m) => new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10)
// Periods chosen for one date: months (m1 to m12) and quarters (q1 to q4) of each chosen year, or the whole year. The end is the first day after.
export function periods(codes) {
  const years = codes.filter(c => /^y\d{4}$/.test(c)).map(c => +c.slice(1)), parts = codes.filter(c => /^(m([1-9]|1[0-2])|q[1-4])$/.test(c)); if (!years.length || years.length + parts.length !== codes.length) throw new Fail('Unknown filter')
  return years.flatMap(y => (parts.length ? parts.map(p => { const n = +p.slice(1), m = p[0] === 'm' ? n - 1 : n * 3 - 3; return [iso(y, m), iso(y, m + (p[0] === 'm' ? 1 : 3))] }) : [[iso(y, 0), iso(y, 12)]]))
}
async function facet(m, { field, op = 'has', value }) {
  if (field === '*') return anywhere(m, String(value ?? ''))
  if (m.key === 'master' && field === 'containers.number') return { [field]: condition(m, { field: 'mbl', op, value }).mbl }
  if (m.key === 'quote' && ['houseBl', 'jobNo'].includes(field)) { const [k, f] = field === 'houseBl' ? ['house', 'hblNo'] : ['job', 'ref'], got = await col(k).find({ $and: [{ quote: { $ne: null } }, { [f]: condition(MODELS.house, { field: 'hblNo', op, value }).hblNo }] }, { projection: { quote: 1 } }).toArray(); return { _id: { $in: got.map(x => x.quote.id) } } }
  if (m.key === 'master' && field === 'houses') { const h = await col('house').find({ $and: [{ master: { $ne: null } }, { $or: ['ref', 'hblNo', 'hawbNo'].map(f => ({ [f]: condition(MODELS.house, { field: 'hblNo', op, value }).hblNo })) }] }, { projection: { master: 1 } }).toArray(); return { _id: { $in: h.map(x => x.master.id) } } }
  return condition(m, { field, op, value })
}
// Filters of one group are joined with "or", the groups with "and".
export async function searchWhere(name, s = {}, user) {
  const { model, groups } = spec(name), m = MODELS[model], and = [], named = list(s?.named).map(String), dates = list(s?.dates).map(d => list(d, 2)), either = w => w.length && and.push({ $or: w })
  for (const g of groups) either([...g.filter(f => named.includes([f].flat()[0])).map(f => tokens(Array.isArray(f) ? f[1] : m.filters.find(x => x[0] === f)[1], user)), ...(g.includes('Current Month') ? dates.flatMap(([f, codes]) => { if (!spec(name).dates.includes(f)) throw new Fail('Unknown filter'); return periods(list(codes).map(String)).map(([from, to]) => ({ [f]: { $gte: from, $lt: to } })) }) : [])])
  for (const g of Map.groupBy(list(s?.find), f => f?.field).values()) either(await Promise.all(g.map(f => facet(m, f || {}))))
  for (const g of list(s?.custom)) either(list(g).map(c => condition(m, c || {})))
  return and.length ? { $and: and } : {}
}
async function lookups(name) {
  const map = async (k, f) => new Map((await col(k).find({}, { projection: f }).toArray()).map(d => [d._id, d]))
  if (name === 'booking') { const bs = await col('booking').find({ state: { $nin: ['Rejected', 'Cancelled'] }, master: { $ne: null }, transporter: { $ne: null } }, { projection: { master: 1, transporter: 1 } }).sort({ _id: 1 }).toArray(); return { user: await map('user', { email: 1 }), vessel: await map('vessel', { name: 1, code: 1 }), transporter: new Map(bs.map(b => [b.master.id, b.transporter])) } }
  return name === 'onboarding' ? {} : { port: await map('port', { name: 1, code: 1, country: 1 }), company: await map('company', { country: 1 }) }
}
const archived = s => ({ named: list(s?.named).includes('Archived') ? ['Archived'] : [] })

function rowsOf(c, ds, x) {
  const g = Map.groupBy(ds.filter(c.base.is), d => c.split.by(d, x)); if (c.filled) g.delete(null)
  const rows = [...(c.split.keys ? c.split.keys.map(k => [k, g.get(k) || []]) : g)].map(([k, r]) => ({ key: k === null ? '' : String(k), name: k === null ? c.heads.map(() => NA) : [c.split.name(k, r[0], x)].flat(), nums: c.make(r) }))
  const at = c.by ?? 0, abc = (a, b) => a.name[0].localeCompare(b.name[0])
  return c.split.keys ? rows : rows.sort(c.order ? (a, b) => c.order.indexOf(a.key) - c.order.indexOf(b.key) : c.abc ? abc : (a, b) => b.nums[at] - a.nums[at] || abc(a, b))
}
export async function dashboard(name, { s, company } = {}, user) {
  const d = spec(name), favs = await favourites(name, user); s ??= favs.find(f => f.home && f.mine)?.s ?? favs.find(f => f.home)?.s ?? { named: d.start }
  const where = buildQuery(MODELS[d.model], { company, ...archived(s) }, user, await searchWhere(name, s, user)), [ds, x] = await Promise.all([col(d.model).find(where, { projection: Object.fromEntries(READ.map(f => [f, 1])) }).toArray(), lookups(name)])
  return { s, favs, items: [...HEAD[name](ds), ...CARDS[name].map(c => ({ key: c.key, title: c.title, w: c.w, charts: c.charts, sizes: !!c.sizes, plain: !!c.plain, heads: c.heads, cols: c.cols, rows: rowsOf(c, ds, x) }))] }
}
// The records behind one row, or behind the whole dashboard when no card is named. Goes with a normal list search.
// `s` is the search the row was counted with and always applies. `chips` is what is left of it in the list, and can only narrow further.
export async function behind({ name, card, key, s, chips }, k, user) {
  if (spec(name).model !== k) throw new Fail('Unknown dashboard'); const and = [await searchWhere(name, s, user), await searchWhere(name, chips, user)]
  if (card) { const c = CARDS[name].find(c => c.key === card); if (!c || typeof key !== 'string' || (c.split.keys && !c.split.keys.includes(key))) throw new Fail('Unknown dashboard row'); and.push(c.base.where, await c.split.where(key, await lookups(name))) }
  return { extra: { $and: and }, ...archived(s) }
}

// ---------- favourites: a saved search, for one user or for all ----------
export async function favourites(name, user) { return (await col('favourite').find({ view: name, $or: [{ user: user._id }, { shared: true }] }).sort({ name: 1 }).toArray()).map(f => ({ _id: f._id, name: f.name, s: f.s, home: f.home, shared: f.shared, mine: f.user === user._id })) }
export async function saveFavourite(view, body, user) {
  const name = String(body?.name ?? '').trim().slice(0, 80), { named, dates, find, custom } = body?.s || {}, s = { named, dates, find, custom }; if (!name) throw new Fail('Give the search a name'); if (JSON.stringify(s).length > 5000) throw new Fail('This search is too long to save')
  await searchWhere(view, s, user); const mine = { view, user: user._id }; if (await col('favourite').countDocuments({ ...mine, name })) throw new Fail(`You already have a favourite named ${name}`, 409); if (await col('favourite').countDocuments(mine) >= 50) throw new Fail('You have 50 favourites here. Delete one first.', 409)
  if (body.home) await col('favourite').updateMany(mine, { $set: { home: false } }); await col('favourite').insertOne({ _id: await nextId('favourite'), ...mine, name, s: JSON.parse(JSON.stringify(s)), home: !!body.home, shared: !!body.shared, on: today() })
  return favourites(view, user)
}
export async function dropFavourite(view, _id, user) { const r = await col('favourite').deleteOne({ _id: Number(_id), view, ...(user.role === 'Administrator' ? { $or: [{ user: user._id }, { shared: true }] } : { user: user._id }) }); if (!r.deletedCount) throw new Fail('Only the person who saved a favourite, or an administrator, can delete it', 403); return favourites(view, user) }
