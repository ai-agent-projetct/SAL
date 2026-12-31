import { col, db, nextId } from './db.js'
import { parseCsv } from '../shared/csv.js'
import { MODELS, addressFor, visible } from '../shared/schema.js'
import { targetActual } from './reports.js'
import { Fail, addDays, chat, cleanFields, create, get, link, may, now, num, round, setting, today, unitsFor, update } from './core.js'
import { chores } from './jobs.js'
import { LINK, linkFor, trackCarrier } from './links.js'
import { EXTRA } from './extras.js'
import { NEWER, priceFor } from './more.js'
import { guardRecord } from './access.js'
import { dueFor } from './setup.js'
import { MORE, keep, checkCredit, eCountryOf, guardStatus, payNow, reach, taxRules } from './features.js'

const open = (k, d, message) => ({ open: `m/${k}/${d._id}`, message: message || `${d.display} created` })
const pick = (o, ...ks) => Object.fromEntries(ks.filter(k => o[k] !== undefined && o[k] !== null).map(k => [k, o[k]]))
const ROUTE = ['transportMode', 'shipmentType', 'cargoType', 'serviceMode', 'incoterm', 'originCountry', 'origin', 'originPort', 'destinationCountry', 'destination', 'destinationPort', 'pickupAddress', 'deliveryAddress']
const UNIT = { teu: 'TEU', weight: 'kg', volume: 'm³', revenue: 'USD', margin: 'USD', quotes: 'Quotes' }
const PARTY = ['customer', 'customerAddress', 'shipper', 'shipperAddress', 'consignee', 'consigneeAddress', 'sendingForwarder', 'sendingForwarderAddress', 'receivingForwarder', 'receivingForwarderAddress']
const WEIGHT = ['packs', 'packUom', 'grossWeight', 'netWeight', 'volume', 'volumetricWeight', 'chargeable', 'chargeableVolume']
const set = (k, d, user, patch, note) => update(k, d._id, patch, user, { internal: true, note })
const move = (k, state, note) => async (d, _, user) => { await set(k, d, user, { state }, note); return { message: `Status is now ${state}` } }

const quotePackages = q => ({ containers: (q.containers || []).map(c => pick(c, 'type', 'count', 'commodity', 'teu')), packages: (q.packages || []).map(p => pick(p, 'type', 'count', 'commodity', 'weight', 'volume', 'isHaz')) })
const partyLines = d => [['Customer', 'customer'], ['Shipper', 'shipper'], ['Consignee', 'consignee']].filter(([, k]) => d[k]).map(([partyType, k]) => ({ partyType, party: d[k], partyAddress: d[k + 'Address'] }))

async function quoteCharges(q, by, doc, user) {
  let n = 0
  for (const c of (q.charges || []).filter(c => c.include !== false)) for (const kind of ['revenue', 'cost']) {
    const rate = kind === 'revenue' ? c.sell : c.buy
    if (!num(rate)) continue
    await create('charge', { kind, charge: c.charge, description: c.description, partner: kind === 'revenue' ? q.customer : c.creditor, basis: c.basis, units: c.units, rate, exRate: 1, currency: q.currency, ppcc: c.ppcc, [by]: link(doc) }, user, { internal: true, quiet: true })
    n++
  }
  return n
}
async function convert(q, user, k, extra = {}) {
  const by = k === 'job' ? 'job' : 'house'
  if (await col(k).countDocuments({ 'quote.id': q._id }) && q.shipmentCount !== 'Multiple') throw new Fail('This quote was already converted. Set Shipment Count to Multiple to convert it again.', 409)
  await checkCredit(q.customer, user, q.ref, num(q.totals?.revenue))
  const d = await create(k, { ...pick(q, 'transPort', ...ROUTE, ...PARTY, ...WEIGHT, 'salesAgent', 'company', 'tags', 'serviceJobType', 'isHaz', 'hazClass', 'unNo', 'goodsValue', 'insuranceValue', 'courierShipment'), quote: link(q), ...(k === 'house' ? { ...quotePackages(q), etd: q.etd, shippingLine: q.transportMode === 'SEA' ? q.carrier : null, airline: q.transportMode === 'AIR' ? q.carrier : null } : {}), parties: partyLines(q), ...extra }, user, { internal: true })
  await quoteCharges(q, by, d, user)
  await set('quote', q, user, { convertedTo: [q.convertedTo, d.ref].filter(Boolean).join(', ') }, `Converted to ${d.ref}`)
  return open(k, d)
}
export const LINE = c => ({ charge: c.charge, description: c.description, uom: c.basis, exRate: c.exRate, qty: c.units, price: c.rate, currency: c.currency, tax: c.tax, ppcc: c.ppcc })

const invoice = by => async (d, _, user) => {
  if (by === 'house' && d.master) { const m = await get('master', d.master.id); if (m.invoiceFromMaster) throw new Fail(`${m.ref} is set to invoice from the master shipment`, 409) }
  const charges = await col('charge').find({ [by + '.id']: d._id, kind: 'revenue', proforma: null }).toArray()
  if (!charges.length) throw new Fail('There are no uninvoiced revenue charges')
  const groups = Map.groupBy(charges, c => c.partner?.id ?? d.customer?.id)
  if (groups.has(undefined)) throw new Fail('Set a debtor on every revenue charge first')
  const orgs = await Promise.all([...groups.keys()].map(id => get('org', id))), stop = orgs.find(o => o.invoiceWarn === 'Blocking message'), warn = orgs.find(o => o.invoiceWarn === 'Warning')
  if (stop) throw new Fail(`${stop.name} cannot be invoiced: ${stop.invoiceWarnText || 'see the internal notes'}`)
  let last
  for (const org of orgs) last = await invoiceFor(org, groups.get(org._id), by, d, user)
  const notes = [...(warn ? [[warn.name, warn.invoiceWarnText || 'see the internal notes']] : []), ...(await col('chargeMaster').find({ _id: { $in: charges.map(c => c.charge?.id).filter(Boolean) }, warnText: { $nin: [null, ''] } }).toArray()).map(c => [c.name, c.warnText])]
  return open('proforma', last, notes.length ? `Created. ${notes.map(([name, text]) => `Note on ${name}: ${text}`).join('. ')}` : groups.size > 1 ? `${groups.size} pro formas created` : undefined)
}
export async function invoiceFor(org, cs, by, d, user, extra = {}) {
  const gst = await taxRules(org, d.company), free = gst.gstTax === 'Zero-rated export'
  const inv = await create('proforma', { customer: link(org), customerAddress: addressFor(org, 'Invoice Address') || org.address, [by]: link(d), quote: d.quote, company: d.company, salesAgent: d.salesAgent, dueDate: await dueFor(org, 'proforma', extra.date || today()), currency: cs[0].currency, lines: cs.map(c => (free ? { ...LINE(c), tax: null } : LINE(c))), ...gst, ...extra }, user, { internal: true })
  for (const c of cs) await update('charge', c._id, { proforma: link(inv) }, user, { internal: true })
  return inv
}
const makeBill = by => async (d, _, user) => {
  const charges = await col('charge').find({ [by + '.id']: d._id, kind: 'cost', bill: null }).toArray()
  if (!charges.length) throw new Fail('There are no unbilled cost charges')
  if (charges.some(c => !c.partner)) throw new Fail('Set a creditor on every cost charge first')
  let last; const groups = Map.groupBy(charges, c => c.partner.id)
  for (const [id, cs] of groups) last = await billFor(await get('org', id), cs, by, d, user)
  return open('bill', last, groups.size > 1 ? `${groups.size} bills created` : undefined)
}
export async function billFor(org, cs, by, d, user, extra = {}) {
  const bill = await create('bill', { vendor: link(org), vendorAddress: org.address, chargeFrom: { house: 'House', master: 'Master', job: 'Service Job' }[by], [by]: link(d), quote: d.quote, company: d.company, salesAgent: d.salesAgent, accountingDate: extra.date || today(), dueDate: await dueFor(org, 'bill', extra.date || today()), currency: cs[0]?.currency, lines: cs.map(LINE), ...extra }, user, { internal: true })
  for (const c of cs) await update('charge', c._id, { bill: link(bill) }, user, { internal: true })
  return bill
}
const billRequest = by => async (d, { vendor }, user) => {
  if (!vendor) throw new Fail('Choose a vendor')
  const cs = await col('charge').find({ [by + '.id']: d._id, kind: 'cost', 'partner.id': vendor.id, bill: null }).toArray()
  if (!cs.length) throw new Fail(`${vendor.name || 'This vendor'} has no unbilled cost charges here`)
  const org = await get('org', vendor.id)
  return open('vendorBillRequest', await create('vendorBillRequest', { [by]: link(d), vendor, email: org.email, charges: cs.map(c => ({ charge: c.charge, description: c.description, creditor: c.partner, currency: c.currency?.name, units: c.units, rate: c.rate, amount: c.amount, meta: c._id })) }, user, { internal: true }))
}
// The connection of the carrier of this shipment, if there is one.
const carrierLink = d => (d.transportMode === 'SEA' && d.shippingLine ? linkFor(LINK.TRACK, { company: d.company, carrier: d.shippingLine }) : null)
async function carrierEvents(k, d, l, user) {
  const m = k === 'house' && d.master ? await get('master', d.master.id) : null, up = k === 'master' ? d : m, at = p => (p ? get('port', p.id).then(x => x.code) : null), booking = up && await col('booking').findOne({ 'master.id': up._id, bookingNo: { $ne: null } }, { sort: { _id: -1 } })
  const found = await trackCarrier(l, { container: (d.containers || []).find(c => c.number)?.number, mbl: up?.mbl || d.masterNo, booking: booking?.bookingNo || d.booking }, { from: await at(d.originPort), to: await at(d.destinationPort) })
  const fresh = await get(k, d._id), rows = [...(fresh.milestones || [])]; let n = 0
  for (const e of found) { // what a person entered stays; what the carrier or the simulation said is replaced
    const i = rows.findIndex(r => r.event === e.event), old = rows[i], ours = !old?.adt || /^(From |Simulated event)/.test(old.description || ''); if (!ours) continue
    const row = { ...old, ...e, public: true, description: `From ${l.name}` }; if (old && old.edt === row.edt && old.adt === row.adt && old.place === row.place && old.description === row.description) continue; n++; if (old) rows[i] = row; else rows.push(row)
  }
  if (n) await keep(k, d._id, { milestones: rows, submitted: true, synced: true }, user, `${n} milestones updated from ${l.name}`); return n
}
// Shipments under way are followed by themselves, each one every six hours.
chores.push(async () => {
  const since = Date.now() - 6 * 36e5; for (const l of await col('connection').find({ kind: LINK.TRACK, active: true, carrier: { $ne: null } }).toArray()) for (const k of ['house', 'master'])
    for (const d of await col(k).find({ 'shippingLine.id': l.carrier.id, transportMode: 'SEA', state: { $nin: ['Cancelled', 'Completed', 'Job Close'] }, etd: { $gt: addDays(today(), -120) }, $or: [{ trackedAt: null }, { trackedAt: { $lt: since } }] }).limit(10).toArray()) {
      await col(k).updateOne({ _id: d._id }, { $set: { trackedAt: Date.now() } }); if ((await carrierLink(d))?._id === l._id) await carrierEvents(k, d, l, null).catch(e => { if (!e.status) console.error(e) })
    }
})
// Without a connection to the carrier, events are simulated from the shipment's own dates.
const track = k => async (d, _, user) => {
  const l = await carrierLink(d); if (l) { const n = await carrierEvents(k, d, l, user); return { message: n ? `${n} milestones updated from ${l.name}` : `${l.name} has nothing new` } }
  const no = d.containers?.[0]?.number || d.packages?.[0]?.number || d.hblNo || d.mbl || d.jobNo || d.ref
  const plan = [['Booking confirmed', d.date, d.origin], ...(d.transportMode === 'SEA' ? [['Loaded on vessel', d.etdLoad || d.etd, d.originPort]] : []), ['Departed', d.etd, d.originPort], ['Arrived', d.eta, d.destinationPort]]
  const rows = [...(d.milestones || [])]; let added = 0
  for (const [event, at, place] of plan) { // required milestones may already be on the list, still without a date
    const i = rows.findIndex(m => m.event === event); if (!at || (i >= 0 && (rows[i].adt || (rows[i].edt && at > today())))) continue
    const m = { containerNumber: no, event, place: place?.name || '', edt: at + 'T09:00', adt: at <= today() ? at + 'T09:00' : null, public: true, description: 'Simulated event' }; added++; if (i < 0) rows.push(m); else rows[i] = { ...rows[i], ...m }
  }  if (!added) throw new Fail((d.milestones || []).length ? 'Milestones are already up to date' : 'Set ETD and ETA first')
  await set(k, d, user, { milestones: rows, ...(k === 'job' ? {} : { submitted: true, synced: true }) }, `${added} simulated milestones added`)
  return { message: `${added} milestones added (simulated)` }
}
const changeStatus = k => async (d, p, user) => {
  const { state, reason } = p
  const allowed = k === 'quote' ? ['Draft', 'Expired', 'Cancelled'] : MODELS[k].states
  if (!allowed.includes(state)) throw new Fail(k === 'quote' ? 'Use the quote buttons for that step. Here you can set Draft, Expired or Cancelled.' : 'Choose a status')
  if (state === d.state) throw new Fail(`Already ${state}`)
  if (!visible(MODELS[k].stateIf?.[state], d)) throw new Fail(`${state} does not apply to this transport mode`)
  if (['house', 'master', 'job'].includes(k)) {
    if (d.state === 'Job Close' && !may(user, 'Reopen closed jobs')) throw new Fail('This job is closed. Ask an administrator to reopen it.', 403)
    if (['Completed', 'Cancelled'].includes(d.state) && state !== 'Job Close' && !may(user, 'Change completed or cancelled shipments')) throw new Fail(`This record is ${d.state.toLowerCase()}. You need the extra right to change it.`, 403)
  }
  if (['Cancelled', 'Disqualified'].includes(state) && !reason) throw new Fail('Give a reason')
  const patch = await guardStatus(k, d, p, user)
  await set(k, d, user, { state, ...patch, ...(k === 'quote' && state === 'Cancelled' ? { cancelReason: reason } : {}) }, reason ? `Status changed: ${reason}` : 'Status changed')
  return { message: `Status is now ${state}` }
}

async function tariffLines(q, kinds) {
  const out = []
  const on = { ...q, carrier: q.carrier || q.shippingLine || q.airline }, rates = new Map((await col('currency').find().toArray()).map(c => [c._id, num(c.rate)])), into = q.currency ? num(q.exRate) || rates.get(q.currency.id) || 1 : 1
  const turned = (x, cur) => { const from = cur ? rates.get(cur.id) || 1 : into; return from === into ? x : { ...x, rate: round(num(x.rate) * into / from) } } // a tariff in another currency, by the current rates
  const match = t => ['transportMode', 'shipmentType', 'cargoType'].every(f => !t[f] || t[f] === q[f]) && ['originPort', 'destinationPort', 'origin', 'destination', 'carrier', 'serviceJobType'].every(f => !t[f] || t[f].id === on[f]?.id) && (t.type !== 'Service Job' || !!q.serviceJobType)
  for (const kind of kinds) {
    const all = (await col(kind === 'buy' ? 'buyTariff' : 'sellTariff').find().toArray()).filter(t => match(t) && (kind === 'buy' || !t.customer || t.customer.id === q.customer?.id))
    const boxes = (q.containers || []).map(x => x.type?.id), kg = num(q.chargeable) || num(q.grossWeight)
    // Weight bands: the band that holds the chargeable weight counts. A minimum replaces a smaller amount.
    const fits = c => c.active !== false && (!c.containerTypes?.length || c.containerTypes.some(t => boxes.includes(t.id))) && (!num(c.weightFrom) || kg >= c.weightFrom) && (!num(c.weightTo) || kg <= c.weightTo) && (!c.from || c.from <= today()) && (!c.to || c.to >= today())
    const least = (basis, rate, c) => { const units = c.containerTypes?.length && ['Container', 'TEU'].includes(basis) ? unitsFor({ containers: q.containers.filter(x => c.containerTypes.some(t => t.id === x.type?.id)) }, basis) : unitsFor(q, basis); return num(c.minAmount) > units * num(rate) ? { units: 1, rate: c.minAmount, note: [`Minimum ${c.minAmount}`, c.note].filter(Boolean).join('. ') } : { units, rate, note: c.note } }
    for (const t of all) for (const c of t.charges || []) if (fits(c)) out.push({ kind, charge: c.charge, basis: c.basis, vendor: t.vendor, carrier: t.carrier, serviceType: t.serviceType, ...turned(least(c.basis, c.rate, c), c.currency || t.currency) })
    if (on.carrier) for (const c of await col('carrierCharge').find({ 'carrier.id': on.carrier.id, active: true }).toArray()) if (['transportMode', 'shipmentType'].every(f => !c[f] || c[f] === q[f]) && fits(c) && num(c[kind])) out.push({ kind, charge: c.charge, basis: c.basis, carrier: c.carrier, vendor: null, ...least(c.basis, c[kind], c) })  }
  return out
}
const fetchTariff = kind => async (q, _, user) => {
  const found = await tariffLines(q, [kind])
  if (!found.length) throw new Fail(`No active ${kind} tariff matches this mode, type and route`)
  const charges = [...(q.charges || [])]
  for (const t of found) {
    const hit = charges.find(c => c.charge?.id === t.charge?.id && (kind === 'sell' || !c.creditor || c.creditor.id === t.vendor?.id))
    if (hit) { hit[kind] = t.rate; if (t.note) { hit.note = t.note; hit.units = t.units } if (kind === 'buy') hit.creditor = t.vendor || hit.creditor } else charges.push({ include: true, source: 'Tariff', charge: t.charge, description: t.charge?.name, basis: t.basis, units: t.units, note: t.note, buy: 0, sell: 0, [kind]: t.rate, creditor: t.vendor, carrier: t.carrier, serviceType: t.serviceType })
  }
  await set('quote', q, user, { charges }, `${found.length} ${kind} tariff rates applied`)
  return { message: `${found.length} ${kind} rates applied` }
}
const group = (k, key, keyOf, merge) => async (d, _, user) => {
  const some = (d[key] || []).some(l => l.similar), rows = [...Map.groupBy(d[key] || [], (l, i) => (some && !l.similar ? `own line ${i}` : keyOf(l))).values()].map(g => (g.length > 1 ? merge(g) : g[0])) // when lines are ticked, only those are grouped
  if (rows.length === (d[key] || []).length) throw new Fail('There are no similar charges to group')
  await set(k, d, user, { [key]: rows }, 'Similar charges grouped'); return { message: `Grouped into ${rows.length} lines` }
}
const requests = (k, d) => col('rateRequest').find({ [k + '.id']: d._id }).toArray(), quoteRequests = q => requests('quote', q)
async function syncVendorRates(id, user, state, k = 'quote') {
  const q = await get(k, id), rs = await requests(k, q), sel = new Set((q.vendorRates || []).filter(v => v.selected).map(v => v.agent?.id))
  await set(k, q, user, { ...(state ? { state } : {}), vendorRates: rs.map(r => ({ selected: sel.has(r.agent.id), agent: r.agent, currency: r.currency?.name || 'USD', total: r.total, status: { Done: 'Vendor Rate Submitted', Renegotiate: 'Renegotiation Requested', 'Renegotiate Rejected': 'Renegotiation Rejected', Cancelled: 'Cancelled' }[r.state] || 'Vendor Rate Submission Pending' })) }, state ? undefined : 'Vendor rates updated')
}
async function askVendors(k, d, { vendors = [], validity }, user, charges) {
  if (!vendors.length) throw new Fail('Choose at least one vendor')
  const have = await requests(k, d)
  for (const v of vendors) {
    const old = have.find(r => r.agent.id === v.id)
    if (old) await update('rateRequest', old._id, { state: 'Renegotiate' }, user, { internal: true })
    else await create('rateRequest', { ...pick(d, 'transportMode', 'shipmentType', 'cargoType', 'originPort', 'destinationPort', 'currency'), agent: v, [k]: link(d), validity: validity || addDays(today(), num(await setting('rateValidDays')) || 14), dueDate: d.estimatedPickup, requestedBy: { id: user._id, name: user.name }, charges: charges.map(c => ({ charge: c.charge, description: c.description, basis: c.basis, units: c.units, buy: 0, minAmount: 0 })) }, user, { internal: true })
  }
  return { message: `Rate requested from ${vendors.length} vendor${vendors.length > 1 ? 's' : ''}` }
}
// The same lines at a part of their price, so tax is reversed in proportion.
const reversal = (d, a) => d.lines.map(l => ({ ...l, qty: num(l.qty ?? 1) * a / d.total })) // the quantity, because a fixed tax counts per unit
async function reversible(k, d, amount) {
  const used = (await col(k).find({ 'reversalOf.id': d._id }).toArray()).reduce((s, b) => s + b.total, 0), a = num(amount) || round(d.total - used)
  if (a <= 0 || round(used + a) > d.total) throw new Fail(`Enter an amount up to ${round(d.total - used)}`)
  return a
}
const copyQuote = (q, extra) => ({ ...q, ref: undefined, state: 'Draft', date: today(), expiryDate: addDays(today(), 30), rejectReason: null, convertedTo: null, signedBy: null, signedOn: null, vendorRates: [], ...extra })
// After a vendor answers or drops out: refresh the comparison, and let the quote go on once nobody is left to wait for.
async function vendorAnswered(r, user) {
  if (r.opportunity) await syncVendorRates(r.opportunity.id, user, undefined, 'opportunity'); if (!r.quote) return
  const q = await get('quote', r.quote.id), rs = await quoteRequests(q), waiting = rs.some(x => ['Draft', 'Renegotiate'].includes(x.state)), again = q.state === 'Vendor Rate Renegotiate Requested'
  await syncVendorRates(q._id, user, waiting || !/Requested$/.test(q.state) ? undefined : again ? 'Vendor Rate Renegotiate Submitted' : rs.some(x => x.state === 'Done') ? 'Vendor Rate Submitted' : 'Draft')
}
const wonBy = async (q, user) => { if (!q.opportunity) return; const o = await col('opportunity').findOne({ _id: q.opportunity.id }); if (o && o.state !== 'Closed') await set('opportunity', o, user, { state: 'Closed', outcome: 'Won', lostReason: null, closedOn: today() }, `Won with ${q.ref}`) }
const AWB = (prefix, serial) => `${prefix ? prefix + '-' : ''}${serial}${Number(serial) % 7}` // the last digit is the usual check digit

const BASIC = {
  house: {
    changeStatus: changeStatus('house'), track: track('house'), milestones: track('house'), proforma: invoice('house'), bill: makeBill('house'), billRequest: billRequest('house'),
    async createMaster(d, _, user) {
      if (d.master) throw new Fail(`Already on ${d.master.name}`)
      const mine = rows => (rows || []).map(x => ({ ...x, house: link(d) })), m = await create('master', { ...pick(d, ...ROUTE, ...WEIGHT, 'company', 'responsible', 'voyageNo', 'vessel', 'shippingLine', 'flightNo', 'airline', 'etd', 'eta', 'autoWeight'), containers: mine(d.containers), packages: mine(d.packages) }, user, { internal: true })
      await set('house', d, user, { master: link(m) }, `Attached to ${m.ref}`); return open('master', m)
    },
    async reExport(d, _, user) {
      if (!may(user, 'Re-export allowed')) throw new Fail('You need the extra right "Re-export allowed"', 403)
      if (await col('house').countDocuments({ 'exportOf.id': d._id })) throw new Fail('A re-export shipment already exists')
      if (d.shipmentType === 'IMP' && !await col('proforma').countDocuments({ 'house.id': d._id, booked: true, moveType: 'Pro Forma' })) throw new Fail('Invoice the import job first: it has no approved pro forma or invoice yet')
      const flip = { origin: 'destination', originPort: 'destinationPort', originCountry: 'destinationCountry', shipper: 'consignee', shipperAddress: 'consigneeAddress', pickupAddress: 'deliveryAddress' }, x = { ...d, master: null, hblNo: null, hawbNo: null, lrNo: null, etd: null, eta: null, atd: null, ata: null, milestones: [], legs: [], transPort: null, masterNo: null, sharedTo: null, sharedFrom: null, quote: null, closedOn: null, billing: null, date: today(), exportOf: link(d) }
      for (const [a, b] of Object.entries(flip)) [x[a], x[b]] = [d[b], d[a]]
      if (d.shipmentType === 'IMP') x.shipmentType = 'EXP'
      return open('house', await create('house', { ...x, state: 'Created' }, user, { internal: true }))
    },
    async packagesFromQuote(d, _, user) {
      if (!d.quote) throw new Fail('This shipment has no quote')
      const p = quotePackages(await get('quote', d.quote.id)); if (!p.containers.length && !p.packages.length) throw new Fail('The quote has no containers or packages')
      await set('house', d, user, p, 'Packages copied from quote'); return { message: 'Packages copied from quote' }
    },
    async clearPackages(d, _, user) { await set('house', d, user, { containers: [], packages: [] }, 'All packages deleted'); return { message: 'All packages deleted' } },
  },
  master: {
    async assignMawb(d, _, user) {
      if (!d.airline) throw new Fail('Set the airline first')
      const s = await col('mawbStock').findOne({ 'airline.id': d.airline.id, state: 'Locked', 'numbers.status': 'Free', 'customer.id': { $in: [...(await col('house').find({ 'master.id': d._id }).toArray()).map(h => h.customer?.id).filter(Boolean), null] } }, { sort: { 'customer.id': -1 } }); if (!s) throw new Fail(`No locked MAWB stock with free numbers for ${d.airline.name}`)
      const n = s.numbers.find(x => x.status === 'Free')
      await set('mawbStock', s, user, { numbers: s.numbers.map(x => (x === n ? { ...x, status: 'Used', master: link(d), usedOn: today(), usedBy: user.name } : x)) }, `${n.number} used on ${d.ref}`)
      await set('master', d, user, { mbl: n.number, mawbRef: n.number, mawbStock: link(s) }, `MAWB ${n.number} assigned`); return { message: `MAWB ${n.number} assigned` }
    },
    changeStatus: changeStatus('master'), track: track('master'), milestones: track('master'), proforma: invoice('master'), bill: makeBill('master'),
    async attachHouses(d, { ids = [] }, user) {
      const want = new Set(ids.map(Number)), houses = await col('house').find({ $or: [{ _id: { $in: [...want] } }, { 'master.id': d._id }] }).toArray()
      for (const h of houses) if (want.has(h._id) && h.master && h.master.id !== d._id) throw new Fail(`${h.ref} is already on ${h.master.name}`)
      for (const h of houses) if (want.has(h._id) !== (h.master?.id === d._id)) await update('house', h._id, { master: want.has(h._id) ? link(d) : null }, user, { internal: true })
      await chat('master', d._id, user, 'log', `${want.size} houses attached`); return { message: `${want.size} houses attached` }
    },
    async carrierBooking(d, _, user) { return open('booking', await create('booking', { ...pick(d, 'transportMode', 'vessel', 'voyageNo', 'originPort', 'destinationPort', 'etd', 'eta', 'company'), carrier: d.shippingLine || d.airline, master: link(d), user: { id: user._id, name: user.name } }, user, { internal: true })) },
  },
  job: { changeStatus: changeStatus('job'), track: track('job'), milestones: track('job'), proforma: invoice('job'), bill: makeBill('job'), billRequest: billRequest('job') },
  booking: { changeStatus: changeStatus('booking') }, ticket: { changeStatus: changeStatus('ticket') },
  prospect: { async createLead(d, _, user) {
    const org = await col('org').findOne({ name: d.name }) || await create('org', { name: d.name, kind: 'Company', partyTypes: ['Customer'], email: d.email, phone: d.phone, mobile: d.mobile, address: d.address, country: d.country, contactPerson: d.contactPerson }, user, { internal: true })
    return open('lead', await create('lead', { prospect: link(d), customer: link(org), customerAddress: d.address, email: d.email, telephone: d.phone, designation: d.designation, department: d.department, mobileNo: d.mobile, mobile: d.mobile, contactPerson: d.contactPerson }, user, { internal: true }))
  } },
  lead: { changeStatus: changeStatus('lead'), async createOpportunity(d, _, user) {
    const o = await create('opportunity', { ...pick(d, 'customer', 'customerAddress', 'contactPerson', 'designation', 'department', 'email', 'telephone', 'mobile', 'salesAgent', 'salesTeam', 'company', 'shipmentType', 'transportMode', 'originPort', 'destinationPort', 'commodity'), lead: link(d) }, user, { internal: true })
    await set('lead', d, user, { state: 'Active' }); return open('opportunity', o)
  } },
  opportunity: { changeStatus: changeStatus('opportunity'),
    async rateRequest(d, p, user) {
      const cs = d.transportMode ? await col('chargeMaster').find({ mode: d.transportMode }).toArray() : []; if (!cs.length) throw new Fail('Set a transport mode that has charges in the charge master first')
      const r = await askVendors('opportunity', d, p, user, cs.map(c => ({ charge: link(c), description: c.name, basis: c.basis, units: unitsFor(d, c.basis) }))); await syncVendorRates(d._id, user, undefined, 'opportunity'); return r
    },
    async sendPricing(d, _, user) { if (d.pricingSent) throw new Fail('Already sent'); await set('opportunity', d, user, { pricingSent: true }, 'Sent for pricing approval'); return { message: 'Sent for pricing approval' } },
    async approvePricing(d, _, user) { if (!may(user, 'Approve any quote')) throw new Fail('Only an administrator or a quote approver can do this', 403); await set('opportunity', d, user, { rateApproved: true }, 'Pricing approved'); return { message: 'Pricing approved' } },
     async createQuote(d, _, user) {
    const q = await create('quote', { ...pick(d, ...ROUTE, 'customer', 'customerAddress', 'salesAgent', 'salesTeam', 'pricingTeam', 'company', 'additionalServices'), quoteFor: d.type, expiryDate: addDays(today(), 30), opportunity: link(d), serviceJobType: d.serviceJobType, containers: (d.containers || []).map(c => pick(c, 'type', 'count')), packages: (d.packages || []).map(p => ({ ...pick(p, 'type', 'count'), weight: p.totalWeight, volume: p.totalVolume })) }, user, { internal: true })
    if (d.state !== 'Active') await set('opportunity', d, user, { state: 'Active', outcome: null, lostReason: null, closedOn: null }); return open('quote', q)
  } },
  quote: {
    changeStatus: changeStatus('quote'),
    async rateRequest(q, p, user) {
      const r = await askVendors('quote', q, p, user, (q.charges || []).filter(c => c.charge)); await syncVendorRates(q._id, user, q.state.includes('Renegotiate') ? 'Vendor Rate Renegotiate Requested' : 'Vendor Rate Requested'); return r
    },
    async selectVendor(q, _, user) {
      const picked = (q.vendorRates || []).filter(v => v.selected)
      if (!picked.length) throw new Fail('Edit the quote and select a vendor rate first')
      const rs = (await quoteRequests(q)).filter(r => ['Done', 'Renegotiate Rejected'].includes(r.state) && picked.some(v => v.agent.id === r.agent.id))
      if (!rs.length) throw new Fail('The selected vendor has not submitted a rate yet')
      const charges = [...(q.charges || [])]
      for (const r of rs) for (const c of r.charges || []) {
        const hit = charges.find(x => x.charge?.id === c.charge?.id && (!x.creditor || x.creditor.id === r.agent.id)), buy = c.units ? round(c.amount / c.units) : c.buy
        if (hit) Object.assign(hit, { buy, creditor: r.agent, source: 'Vendor' }); else charges.push({ include: true, source: 'Vendor', creditor: r.agent, charge: c.charge, description: c.description || c.charge?.name, basis: c.basis, units: c.units, buy, sell: round(buy * 1.15) })
      }
      await set('quote', q, user, { charges }, 'Vendor rates applied to charges'); return { message: 'Vendor rates applied to charges' }
    },
    async sendForApproval(q, _, user) {
      if (!q.customer) throw new Fail('Set the customer first'); if (!q.charges?.length) throw new Fail('Add at least one charge first')
      const who = q.approver || user?.approver; await set('quote', q, user, { state: 'To Approve', approver: who }, 'Sent for approval'); return { message: `Sent to ${who?.name || 'an administrator'} for approval` }
    },
    async approve(q, _, user) { approver(q, user); await set('quote', q, user, { state: 'Approved', rejectReason: null }, 'Approved'); return { message: 'Quote approved' } },
    async reject(q, { reason }, user) { approver(q, user); if (!reason) throw new Fail('Give a reason'); await set('quote', q, user, { state: 'Rejected', rejectReason: reason }, `Rejected: ${reason}`); return { message: 'Quote rejected' } },
    async publish(q, _, user) {
      if (!q.customer) throw new Fail('Set the customer first'); if (!q.charges?.length) throw new Fail('Add at least one charge first')
      if (q.approver && q.state !== 'Approved') throw new Fail(`${q.approver.name} must approve this quote first`)
      const least = num(await setting('quoteMinMargin')); if (least > 0 && q.state !== 'Approved' && q.totals?.margin < least) throw new Fail(`The margin is ${q.totals.margin}%. Below ${least}% this quote must be approved first: use Send for Approval.`)
      await set('quote', q, user, { state: 'Sent' }, 'Published to customer (email simulated)'); return { message: 'Quote published (email simulated)' }
    },
    async accept(q, { signedBy, mode }, user) { if (q.expiryDate && q.expiryDate < today()) throw new Fail('This quote has expired. Revise it first.'); await set('quote', q, user, { ...(mode && chosen(q, mode)), state: 'Accepted', signedBy: signedBy || q.contactPerson || q.customer?.name, signedOn: now() }, 'Accepted by customer'); await wonBy(q, user)
      if (q.salesAgent && await setting('quoteFollowUp') !== 'No') await create('activity', { name: `Convert ${q.ref} to a ${q.quoteFor === 'Service Job' ? 'service job' : 'shipment'}`, type: 'To Do', assignedTo: q.salesAgent, dueDate: addDays(today(), 1), docLabel: q.ref, docModel: 'quote', docId: q._id }, user, { internal: true, quiet: true })
      return { message: 'Quote accepted. Convert it now, or the sales agent finds it in the Action Centre.' } },
    async markLost(q, { lostReason, reason }, user) { if (!lostReason) throw new Fail('Choose the reason it was lost'); await set('quote', q, user, { state: 'Rejected', lostReason, rejectReason: reason || null }, `Lost: ${lostReason}${reason ? `. ${reason}` : ''}`); return { message: 'Quote marked as lost' } },
    async roadQuote(q, _, user) { // the truck leg to the port of loading
      const n = await create('quote', { ...copyQuote(q, {}), mainQuote: link(q), transportMode: 'ROA', cargoType: q.cargoType === 'FCL' ? 'FTL' : 'LTL', carrier: null, destination: q.origin && q.originPort ? q.origin : q.destination, destinationPort: q.originPort, transPort: null, containers: [], charges: [] }, user, { internal: true })
      await db.collection('chatter').insertOne({ model: 'quote', id: n._id, type: 'note', user: 'System', at: new Date().toISOString(), text: 'Check the pickup and delivery places, then use Fetch Buy Tariff and Fetch Sell Tariff for road rates.' }); return open('quote', n)
    },
    renegotiate: move('quote', 'Renegotiate', 'Customer asked to renegotiate'),
    toShipment: (q, _, user) => convert(q, user, 'house'), toDirect: (q, _, user) => convert(q, user, 'house', { directShipment: true }), toJob: (q, _, user) => convert(q, user, 'job'),
    async revise(q, _, user) { const n = await create('quote', copyQuote(q, { previousQuote: link(q) }), user, { internal: true }); if (q.state !== 'Rejected') await set('quote', q, user, { state: 'Expired' }, `Replaced by ${n.ref}`); return open('quote', n) },
    async customerPreview(q) { const doc = q.quoteFor === 'Service Job' ? 'Job Quotation' : q.multimodalShipment ? 'Multimodal Quotation' : q.multiCarrier ? 'Multi-Carrier Quotation' : 'Quotation'; return { open: `print/quote/${q._id}?doc=${encodeURIComponent(doc)}`, message: 'This is what the customer receives' } },
    async share(q) { return { message: 'Link ready', link: { path: `/#/quote/${q._id}`, title: `Quote ${q.ref}`, text: 'The customer signs in to the portal and lands on this quote.' } } },
    async supplementary(q, _, user) { return open('quote', await create('quote', copyQuote(q, { mainQuote: link(q), charges: [] }), user, { internal: true })) },
    fetchBuy: fetchTariff('buy'), fetchSell: fetchTariff('sell'),
    async fetchMaster(q, _, user) {
      const all = (await col('chargeMaster').find({ variantOf: null }).toArray()).filter(c => !c.mode || c.mode === q.transportMode), price = await priceFor(q.customer, q.company), have = new Set((q.charges || []).map(c => c.charge?.id)), add = all.filter(c => !have.has(c._id))
      if (!add.length) throw new Fail('Every matching charge is already on the quote')
      await set('quote', q, user, { charges: [...(q.charges || []), ...add.map(c => { const units = unitsFor(q, c.basis); return { include: true, source: 'Charge Master', charge: link(c), description: c.salesText || c.name, basis: c.basis, units, buy: c.buy, sell: price(c, units) } })] }, `${add.length} charges added from charge master`); return { message: `${add.length} charges added` }
    },
    async detachCharges(q, _, user) { await set('quote', q, user, { charges: [] }, 'All charges detached'); return { message: 'All charges detached' } },
    async quoteCurrency(q, { currency, rate }, user) {
      if (!currency) throw new Fail('Choose a currency')
      const c = await get('currency', currency.id), next = num(rate) || num(c.rate) || 1, prev = num(q.exRate) || 1, f = next / prev
      await set('quote', q, user, { currency: link(c), exRate: next, charges: (q.charges || []).map(x => ({ ...x, buy: round(num(x.buy) * f), sell: round(num(x.sell) * f) })) }, `Rates converted to ${c.name}`); return { message: `Rates converted to ${c.name}` }
    },
    groupCharges: group('quote', 'charges', c => [c.charge?.id, c.creditor?.id, c.basis, c.include].join(), g => { const units = g.reduce((s, c) => s + num(c.units), 0), avg = k => (units ? g.reduce((s, c) => s + num(c.units) * num(c[k]), 0) / units : 0); return { ...g[0], units, buy: avg('buy'), sell: avg('sell') } }),
  },
  rateRequest: {
    async submitRate(r, _, user) {
      if (!r.total) throw new Fail('Enter a buy rate on at least one charge first')
      await set('rateRequest', r, user, { state: 'Done' }, 'Rate submitted')
      await vendorAnswered(r, user)
      return { message: 'Rate submitted' }
    },
    async cancelRate(r, { reason }, user) { if (!reason) throw new Fail('Give a reason'); await set('rateRequest', r, user, { state: 'Cancelled' }, `Cancelled: ${reason}`); await vendorAnswered(r, user); return { message: 'Rate request cancelled' } },
    async rejectRate(r, { reason }, user) { await set('rateRequest', r, user, { state: 'Renegotiate Rejected' }, `Vendor keeps the rate${reason ? `: ${reason}` : ''}`); await vendorAnswered(r, user); return { message: 'The vendor keeps the first rate' } },
    async renegotiateRate(r, _, user) { await set('rateRequest', r, user, { state: 'Renegotiate' }); if (r.quote) await syncVendorRates(r.quote.id, user, 'Vendor Rate Renegotiate Requested'); if (r.opportunity) await syncVendorRates(r.opportunity.id, user, undefined, 'opportunity'); return { message: 'Renegotiation requested' } },
  },
  vendorBillRequest: {
    async uploadBill(r, p, user) { if (!p.billNumber || !num(p.total)) throw new Fail('Enter the bill number and total'); await set('vendorBillRequest', r, user, { state: 'Vendor Bill Upload - Approval Pending', rejectReason: null, bills: [...(r.bills || []), { number: p.billNumber, billDate: p.billDate || today(), currency: 'USD', total: p.total, state: 'Submitted', file: p.file }] }, `Bill ${p.billNumber} uploaded`); return { message: 'Bill uploaded for approval' } },
    async approveBill(r, _, user) {
      const by = r.house ? 'house' : 'job', d = await get(by, r[by].id), b = r.bills.at(-1), cs = await col('charge').find({ _id: { $in: r.charges.map(c => c.meta) }, bill: null }).toArray()
      if (!cs.length) throw new Fail('These charges were already billed')
      const bill = await billFor(await get('org', r.vendor.id), cs, by, d, user, { reference: b.number, date: b.billDate, billRequest: link(r) })
      await set('vendorBillRequest', r, user, { state: 'Vendor Bill Approved', reviewedBy: { id: user._id, name: user.name }, reviewedOn: now(), bills: r.bills.map((x, i, a) => (i === a.length - 1 ? { ...x, state: 'Approved' } : x)) }, `Approved as ${bill.ref}`)
      return open('bill', bill, Math.abs(bill.total - b.total) > 0.01 ? `Bill created. Vendor total ${b.total} differs from charges ${bill.total}` : undefined)
    },
    async rejectBill(r, { reason }, user) { if (!reason) throw new Fail('Give a reason'); await set('vendorBillRequest', r, user, { state: 'Vendor Bill Rejected', rejectReason: reason, reviewedBy: { id: user._id, name: user.name }, reviewedOn: now(), bills: r.bills.map((x, i, a) => (i === a.length - 1 ? { ...x, state: 'Rejected' } : x)) }); return { message: 'Vendor bill rejected' } },
  },
  org: { async sendOnboarding(d, _, user) { if (!d.email) throw new Fail('Add an email address first'); await set('org', d, user, { state: 'Onboarding Form Sent', onboardingSent: num(d.onboardingSent) + 1 }, `Onboarding form sent to ${d.email} (email simulated)`); return { message: 'Onboarding form sent (email simulated)' } }, receiveOnboarding: move('org', 'Onboarding Form Received', 'Onboarding form received') },
  proforma: {
    async sendInvoice(d, _, user) { if (!d.lines?.length) throw new Fail('Add at least one charge line first'); await set('proforma', d, user, { sentOn: now(), ...(d.state === 'To Approve' ? { state: 'Sent' } : {}) }, 'Sent by email (simulated)'); return { message: 'Sent to the customer (email simulated)' } },
    async approveInvoice(d, _, user) { if (!d.lines?.length) throw new Fail('Add at least one charge line first'); await set('proforma', d, user, { state: 'Approved' }, 'Approved'); return { message: 'Approved. Create the invoice next.' } },
    async resetProforma(d, _, user) { if (d.paid) throw new Fail('This pro forma has payments'); await set('proforma', d, user, { state: 'To Approve' }, 'Reset to draft'); return { message: 'Pro forma can be edited again' } },
    async createInvoice(d, _, user) { const y = today().slice(0, 4), eCountry = await eCountryOf(d), invoiceNo = `INV/${y}/${String(await nextId(`ref:INV/${y}`)).padStart(5, '0')}`; await set('proforma', d, user, { state: 'Invoiced', invoiceNo, invoicedOn: today(), invoiced: true, eCountry }, `Tax invoice ${invoiceNo} created`); return { message: `Tax invoice ${invoiceNo} created` } },    async creditNote(d, { amount, reason }, user) {
      if (!reason && await setting('creditNoteReason') === 'Yes') throw new Fail('Give a reason for the credit note')
      const a = await reversible('proforma', d, amount), n = await create('proforma', { ...pick(d, 'customer', 'customerAddress', 'house', 'master', 'job', 'quote', 'company', 'currency', 'salesAgent'), moveType: 'Credit Note', state: 'Invoiced', reversalOf: link(d), rounded: round(num(d.rounded) * a / d.total), dueDate: today(), lines: reversal(d, a) }, user, { internal: true }), used = Math.min(d.due, n.total)
      if (used > 0) for (const [x, other] of [[d, n], [n, d]]) await set('proforma', x, user, { payments: [...(x.payments || []), { date: today(), amount: used, reference: other.ref }] }, `${used} settled with ${other.ref}${reason ? `: ${reason}` : ''}`)
      return open('proforma', n)
    }, payment: payNow('proforma'),
    async cancelInvoice(d, _, user) { if (d.paid) throw new Fail('This pro forma has payments'); await release('proforma', d, user); await set('proforma', d, user, { state: 'Cancel' }, 'Cancelled'); return { message: 'Pro forma cancelled, charges released' } },
    groupCharges: async (d, p, user) => { if (d.state !== 'To Approve') throw new Fail('Only open pro formas can be regrouped'); return group('proforma', 'lines', l => [l.charge?.id, l.uom, l.exRate, l.tax?.id].join(), g => { const qty = g.reduce((s, l) => s + num(l.qty), 0); return { ...g[0], qty, price: qty ? g.reduce((s, l) => s + num(l.qty) * num(l.price), 0) / qty : 0 } })(d, p, user) },
  },
  bill: {
    async post(d, _, user) { if (!d.lines?.length) throw new Fail('Add at least one line first'); if (!d.dueDate) throw new Fail('Set the due date first')
      if (d.moveType === 'Bill' && await setting('billNeedsFile') === 'Yes' && !await db.collection('files').countDocuments({ $or: [{ model: 'bill', id: d._id }, ...(d.billRequest ? [{ model: 'vendorBillRequest', id: d.billRequest.id }] : [])] })) throw new Fail('Attach the vendor invoice first: use the paper clip beside the messages')
      if (d.moveType === 'Bill' && d.reference && await setting('uniqueBillRef') !== 'No') { const twin = await col('bill').findOne({ _id: { $ne: d._id }, moveType: 'Bill', 'vendor.id': d.vendor?.id, reference: d.reference, state: { $in: ['Posted', 'Paid'] } }); if (twin) throw new Fail(`${d.vendor.name} already sent bill ${d.reference}: see ${twin.ref}`, 409) }
      await set('bill', d, user, { state: 'Posted', label: d.label || d.ref }, 'Posted'); return { message: 'Bill posted' } },
    approveBill: (d, p, user) => ACTIONS.bill.post(d, p, user),
    async rejectSent(d, { reason }, user) { if (!reason) throw new Fail('Give a reason'); await set('bill', d, user, { state: 'Draft', rejectReason: reason }, `Rejected: ${reason}`); return { message: 'Rejected. The bill is a draft again.' } },
    payment: payNow('bill'),
    async debitNote(d, { amount, reason }, user) {
      const a = await reversible('bill', d, amount)
      return open('bill', await create('bill', { ...pick(d, 'vendor', 'vendorAddress', 'house', 'master', 'job', 'chargeFrom', 'company', 'currency'), moveType: 'Debit Note', state: 'Posted', reversalOf: link(d), rounded: round(num(d.rounded) * a / d.total), reference: reason, dueDate: today(), lines: reversal(d, a) }, user, { internal: true }))
    },
    async allocate(d, _, user) {
      let due = d.due, n = 0; const payments = [...(d.payments || [])]
      for (const b of await col('bill').find({ 'vendor.id': d.vendor.id, moveType: 'Debit Note', booked: true, due: { $gt: 0 } }).toArray()) {
        const a = Math.min(due, b.due); if (a <= 0) break
        due = round(due - a); n++; payments.push({ date: today(), amount: a, reference: b.ref })
        await update('bill', b._id, { payments: [...(b.payments || []), { date: today(), amount: a, reference: d.ref }] }, user, { internal: true, note: `Allocated to ${d.ref}` })
      }
      if (!n) throw new Fail('This vendor has no outstanding debits')
      await set('bill', d, user, { payments }, 'Outstanding debits allocated'); return { message: `${n} debit note${n > 1 ? 's' : ''} allocated` }
    },
    async autoComplete(d, { bill }, user) {
      if (!bill) throw new Fail('Choose the bill to copy from'); if (d.lines?.length) throw new Fail('This bill already has lines. Delete them first.')
      const b = await get('bill', bill.id); if (!b.lines?.length) throw new Fail(`${b.ref} has no lines`)
      await set('bill', d, user, { currency: b.currency, lines: b.lines.map(({ charge, description, exRate, currency, analytic, analyticTags, qty, price, disc, tax }) => ({ charge, description, exRate, currency, analytic, analyticTags, qty, price, disc, tax })) }, `Lines copied from ${b.ref}`); return { message: `Lines copied from ${b.ref}` }
    },
    async resetDraft(d, _, user) { if (d.paid) throw new Fail('This bill has payments'); await set('bill', d, user, { state: 'Draft' }, 'Reset to draft'); return { message: 'Bill is a draft again' } },
    async setChecked(d, _, user) { await set('bill', d, user, { toCheck: false }, 'Set as checked'); return { message: 'Bill is checked' } },
    async cancelBill(d, _, user) { await release('bill', d, user); await set('bill', d, user, { state: 'Cancelled' }, 'Cancelled'); return { message: 'Bill cancelled, charges released' } },
  },
  target: { async targetLines(t, _, user) {
    if (!t.from || !t.to || t.from > t.to) throw new Fail('Set the target start and end dates first')
    const keys = Object.keys(UNIT).filter(k => num(t[k])), months = []; if (!keys.length) throw new Fail('Enter at least one target value first')
    for (let m = t.from.slice(0, 7); m <= t.to.slice(0, 7); m = addDays(`${m}-28`, 5).slice(0, 7)) months.push(m)
    if (months.length > 36) throw new Fail('A target can cover at most 36 months')
    const by = await targetActual(t, months); await set('target', t, user, { months: months.flatMap((m, i) => keys.map(k => ({ period: m, param: k, value: round(t[k] / months.length), unit: UNIT[k], actual: by[i][k] }))) }, 'Monthly target lines generated'); return { message: `${months.length} months generated` }
  } },
  mawbStock: {
    async lock(d, _, user) {
      const n = num(d.count); if (!/^\d{4,7}$/.test(d.serial || '')) throw new Fail('Enter an AWB serial number of 4 to 7 digits first'); if (!Number.isInteger(n) || n < 1 || n > 1000) throw new Fail('No of Count must be between 1 and 1000')
      if (Number(d.serial) + n - 1 >= 10 ** d.serial.length) throw new Fail('The range runs past the last serial number')
      const { airlinePrefix } = await get('carrier', d.airline.id), have = new Map((d.numbers || []).filter(x => x.status === 'Used').map(x => [x.number, x])), numbers = Array.from({ length: n }, (_, i) => AWB(airlinePrefix, String(Number(d.serial) + i).padStart(d.serial.length, '0'))).map(number => have.get(number) || { number, status: 'Free' })
      if ([...have.keys()].some(x => !numbers.some(y => y.number === x))) throw new Fail('The new range leaves out numbers that are already used')
      const clash = await col('mawbStock').findOne({ _id: { $ne: d._id }, 'numbers.number': { $in: numbers.map(x => x.number) } }); if (clash) throw new Fail(`Some numbers are already in ${clash.name}`)
      await set('mawbStock', d, user, { state: 'Locked', numbers }, `${n} numbers locked`); return { message: `${n} MAWB numbers ready to use` }
    },
    unlock: move('mawbStock', 'Draft', 'Unlocked'),
  },
  containerNumber: { changeStatus: changeStatus('containerNumber') },
  activity: { async done(d, b, user) { const r = await move('activity', 'Done', 'Done')(d, b, user); if (d.docModel && d.docId) await chat(d.docModel, d.docId, user, 'log', `${d.type || 'Activity'} done: ${d.name}`); return r } },
  mapping: {
    async scan(d, { csv }, user) {
      const rows = parseCsv(csv || ''), h = (d.headerRow || 1) - 1, head = rows[h] || [], body = rows.slice(h + 1).filter(r => r.some(Boolean))
      if (!body.length) throw new Fail('No data rows found below the header row')
      if (body.length > 5000) throw new Fail('Import at most 5000 rows at a time')
      const fields = Object.values(MODELS[d.model].fields), norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '')
      const old = new Map((d.columns || []).filter(c => c.field).map(c => [c.source, c])), plan = d.template ? (await get('etlTemplate', d.template.id)).fields || [] : []
      const lost = plan.filter(p => p.needed && !head.some(s => norm(s) === norm(p.source || ''))); if (lost.length) throw new Fail(`The file has no column ${lost.map(p => p.source).join(', ')}`)
      const keyOf = v => fields.find(f => [f.key, f.label].some(x => norm(x) === norm(v || '')))?.key || '', planned = p => p && { source: p.source, field: keyOf(p.field), defaultValue: p.defaultValue }
      await set('mapping', d, user, { state: 'Scanned', rowCount: body.length, columns: [...head.map(s => old.get(s) || planned(plan.find(p => norm(p.source || '') === norm(s))) || { source: s, field: keyOf(s) }), ...plan.filter(p => p.defaultValue && !head.some(s => norm(s) === norm(p.source || ''))).map(planned)] }, `${body.length} rows scanned`)
      await col('mapping').updateOne({ _id: d._id }, { $set: { data: { head, body } } }); return { message: `${body.length} rows found. Check the column mapping, then run the operation.` }
    },
  },
}
// The extra buttons live in features.js, extras.js and more.js; the last one wins.
export const ACTIONS = Object.fromEntries([...new Set([BASIC, MORE, EXTRA, NEWER].flatMap(Object.keys))].map(k => [k, { ...BASIC[k], ...MORE[k], ...EXTRA[k], ...NEWER[k] }]))
// The customer took one transport mode of a multimodal offer: only its charges stay, and the shipment will use it.
function chosen(q, mode) {
  if (!q.multimodalShipment || !q.modeAmounts?.some(m => m.mode === mode)) throw new Fail('That transport mode is not part of this quote')
  const leg = (q.modes || []).find(m => m.transportMode === mode) || {}, same = mode === q.transportMode
  return { acceptedMode: mode, transportMode: mode, cargoType: leg.cargoType || (same ? q.cargoType : { SEA: 'FCL', AIR: 'LSE', ROA: 'FTL', COU: 'CR' }[mode] || null), ...Object.fromEntries(['shipmentType', 'originPort', 'destinationPort'].filter(f => leg[f]).map(f => [f, leg[f]])), ...(!same && { carrier: null }), charges: q.charges.map(c => ({ ...c, include: c.include !== false && (c.legMode || q.transportMode) === mode, legMode: c.legMode || q.transportMode })) }
}
function approver(q, user) { if (!may(user, 'Approve any quote') && !(q.quoteFor !== 'Service Job' && may(user, 'Approve freight quotes')) && q.approver?.id !== user._id) throw new Fail('Only the quote approver or an administrator can do this', 403) }
export async function release(k, d, user) { for (const c of await col('charge').find({ [k + '.id']: d._id }).toArray()) await update('charge', c._id, { [k]: null }, user, { internal: true }) }

// Values arrive as text: linked records are matched by name, code or reference.
export async function findRel(f, v) { const hit = await col(f.opt).findOne({ $or: [{ name: v }, { code: v }, { ref: v }, { display: v }] }); if (!hit) throw new Fail(`${f.label} "${v}" not found`); return link(hit) }
// made gets every new record. known gives the id of the record that a row updates, or null when several records fit.
export async function importRows(k, rows, user, made = () => {}, known = new Map()) {
  const m = MODELS[k], errors = [], records = [], table = m.lines[m.importLines], put = []; let created = 0, updated = 0
  // With a table, such as the charges of a tariff, rows below each other with the same name, or no name, make one record.
  for (const [i, r] of rows.entries()) { const last = put.at(-1); if (table && last && (!r.name || r.name === last.r.name)) { last.at.push(i); last.all.push(r) } else put.push({ r, at: [i], all: [r] }) }
  for (const { r, at, all } of put) {
    try {
      const body = k === 'sailing' || k === 'air' ? { source: 'Imported' } : {}
      for (const [key, v] of Object.entries(r)) {
        const f = Object.hasOwn(m.fields, key) && m.fields[key]; if (!f || v === '' || v === undefined) continue
        if (f.type !== 'rel') { body[key] = v; continue }
        body[key] = await findRel(f, v)
      }
      if (table) { body[table.key] = []; for (const x of all) { const line = {}; for (const c of table.cols) { const v = x[`${table.key}.${c.key}`]; if (v === '' || v === undefined || v === null) continue; if (c.type === 'rel') line[c.key] = await findRel(c, v); else if (c.type === 'rels') { line[c.key] = []; for (const y of String(v).split(/[,;|]/).map(y => y.trim()).filter(Boolean)) line[c.key].push(await findRel(c, y)) } else line[c.key] = v } if (Object.keys(line).length) body[table.key].push(line) } }
      if (r.ref && m.prefix) { // a Reference column updates that record instead of adding one
        const d = await col(k).findOne({ ref: r.ref }); if (!d) throw new Fail(`Reference "${r.ref}" not found`); await guardRecord(user || {}, k, d._id)
        await update(k, d._id, body, user, { note: 'Bulk update from Excel' }); updated++; records.push(r.ref)
      } else if (known.has(r)) {
        const id = known.get(r); if (!id) throw new Fail('More than one record fits this row'); await guardRecord(user || {}, k, id)
        await update(k, id, body, user, { note: 'Updated by an import' }); updated++
      } else { made(await create(k, body, user)); created++ }
    } catch (e) { if (!e.status) throw e; for (const i of at) errors.push(`Row ${i + 1}: ${e.message}`) }
  }
  return { created, updated, errors, records }
}
// ponytail: one queue for all actions, so a double click cannot invoice or pay twice. Use per-record locks if several servers share one database.
let queue = Promise.resolve()
const calling = new Set() // calls to other systems wait for nobody, but one record makes one call at a time
export const runAction = (...a) => {
  if (MODELS[a[0]]?.actions.find(x => x.key === a[2])?.remote) { const id = `${a[0]}/${+a[1]}`; if (calling.has(id)) return Promise.reject(new Fail('This is already being sent. Wait for the answer.', 409)); calling.add(id); return act(...a).finally(() => calling.delete(id)) }
  const r = queue.then(() => act(...a)); queue = r.catch(() => {}); return r
}
async function act(k, id, key, params, user) {
  const def = MODELS[k].actions.find(a => a.key === key), fn = ACTIONS[k]?.[key]
  if (!def || !fn) throw new Fail('Unknown action', 404)
  const d = await get(k, id)
  if (def.states && !def.states.includes(d.state)) throw new Fail(`Not available while the status is ${d.state}`, 409)
  if (def.showIf && !visible(def.showIf, d)) throw new Fail('Not available for this record', 409)
  if (def.hideIf && visible(def.hideIf, d)) throw new Fail('Not available for this record any more', 409)
  const p = def.picker ? { ids: params?.ids } : { ...cleanFields((def.form || []).filter(f => !['state', 'csv', 'doc'].includes(f.type)), params), ...(typeof params?.text === 'string' ? { text: params.text.slice(0, 2e5) } : {}), ...(params?.state ? { state: String(params.state) } : {}), ...(typeof params?.csv === 'string' ? { csv: params.csv } : {}) }
  return fn(d, p, user)
}
// Buttons on the charge list, for one shipment or job.
export async function chargeListAction(key, by, id, kind, user) {
  if (!['house', 'master', 'job'].includes(by) || !['revenue', 'cost'].includes(kind)) throw new Fail('Open the charges from a shipment or job first')
  const d = await get(by, id), have = new Set((await col('charge').find({ [by + '.id']: d._id, kind }).toArray()).map(c => c.charge?.id)); let rows = []
  if (key === 'fetchTariff') rows = (await tariffLines({ ...d, currency: null }, [kind === 'cost' ? 'buy' : 'sell'])).map(t => ({ charge: t.charge, basis: t.basis, units: t.units, rate: t.rate, partner: kind === 'cost' ? t.vendor : d.customer }))
  else if (key === 'fetchFromQuote') { if (!d.quote) throw new Fail('This record has no quote'); rows = ((await get('quote', d.quote.id)).charges || []).filter(c => c.include !== false).map(c => ({ charge: c.charge, description: c.description, basis: c.basis, units: c.units, ppcc: c.ppcc, rate: kind === 'cost' ? c.buy : c.sell, partner: kind === 'cost' ? c.creditor : d.customer })) } else throw new Fail('Unknown action')
  rows = rows.filter(r => num(r.rate) && !have.has(r.charge?.id)); if (!rows.length) throw new Fail('No new charges to add')
  for (const r of rows) await create('charge', { ...r, kind, [by]: link(d) }, user, { internal: true, quiet: true })
  return { message: `${rows.length} charges added` }
}
