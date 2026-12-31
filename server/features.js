// Rules and buttons on top of the basic documents in actions.js: guided status, credit limit, payments,
// journal entries, CASS, milestones, branches, transshipment, e-AWB, e-invoice, warehouse, trips and integration keys.
import { createHash, randomBytes } from 'node:crypto'
import { Binary } from 'mongodb'
import { col, db } from './db.js'
import { parseCsv } from '../shared/csv.js'
import { MODELS, NEXT, visible } from '../shared/schema.js'
import { Fail, addDays, audit, chat, create, get, hooks, link, may, now, num, prepare, refreshFin, round, setting, today, unitsFor, update } from './core.js'
import { release } from './actions.js'
import { chores, runSchedule, sendHook } from './jobs.js'
import { LINK, checkMessage, linkFor, testLink, transmit } from './links.js'
import { rateOn } from './reports.js'

const set = (k, d, user, patch, note) => update(k, d._id, patch, user, { internal: true, note })
const step = (k, state, extra = () => ({})) => async (d, p, user) => { await set(k, d, user, { state, ...extra(d, p, user) }, `${state}${p?.reason ? `: ${p.reason}` : ''}`); return { message: `Status is now ${state}` } }
const say = message => ({ message })
// Saves the answer of an outside system. Someone may have changed the record in the meantime, and the answer must not get lost.
export const keep = async (k, id, patch, user, note) => { for (let i = 0; ; i++) try { return await update(k, id, patch, user, { internal: true, note }) } catch (e) { if (e.status !== 409 || i > 4) throw e } }
const sum = (a, f) => round(a.reduce((s, x) => s + num(f(x)), 0))
const sha = s => createHash('sha256').update(s).digest('hex')
const country = async ref => (ref ? (await col('country').findOne({ _id: ref.id }))?.code ?? null : null)

// ---------- guided status changes ----------
// Returns what else must be saved with the new status, or fails with the reason why it is not allowed yet.
export async function guardStatus(k, d, p, user) {
  const { state, reason } = p, steps = NEXT[k]?.[d.state]?.filter(s => visible(MODELS[k].stateIf?.[s], d)), patch = {}
  if (steps && !steps.includes(state)) {
    if (!may(user, 'Skip status steps')) throw new Fail(`From ${d.state} the next step is ${steps.join(' or ')}. The extra right "Skip status steps" allows other steps.`, 403)
    if (!reason) throw new Fail(`${state} is not the next step after ${d.state}. Give a reason for skipping steps.`)
  }
  if (k === 'opportunity') {
    if (state === 'Closed') { if (!p.outcome) throw new Fail('Choose Won or Lost to close this opportunity'); if (p.outcome === 'Lost' && !p.lostReason) throw new Fail('Choose the reason it was lost'); Object.assign(patch, { outcome: p.outcome, lostReason: p.outcome === 'Lost' ? p.lostReason : null, closedOn: today() }) } else Object.assign(patch, { outcome: null, lostReason: null, closedOn: null })
  }
  if (k === 'house' && state === 'Booked') { await checkCredit(d.customer, user, d.ref); if (!d.quote && await setting('bookingNeedsQuote') === 'Yes') throw new Fail(`${d.ref} has no quote. A quote is needed before a shipment is booked.`, 409) }
  if (['house', 'master', 'job'].includes(k)) {
    if (state === 'Job Close' && await setting('closeNeedsFile') === 'Yes' && !await db.collection('files').countDocuments({ model: k, id: d._id })) throw new Fail(`Attach a document to ${d.ref} before you close it`, 409)
    if (['Completed', 'Job Close'].includes(state) && d.state !== 'Job Close') {
      const open = await openBilling(k, d, state)
      if (open.length) {
        const text = `${d.ref} cannot be set to ${state}: ${open.join(', ')}`
        if (!may(user, 'Close with open billing')) throw new Fail(`${text}.`, 409); if (!reason) throw new Fail(`${text}. Give a reason to do it anyway.`, 409)
        await chat(k, d._id, user, 'log', `${state} with open billing (${open.join(', ')}): ${reason}`)
      }
    }
    patch.closedOn = state === 'Job Close' ? today() : null
    if (state === 'In Transit' && !d.atd) patch.atd = today()
    if (state === 'Arrived' && !d.ata) patch.ata = today()
  }
  return patch
}
const many = (n, one, more = one + 's') => `${n} ${n === 1 ? one : more}`
// What still stands between a job and its completion or closing.
export async function openBilling(k, d, state = 'Job Close') {
  await refreshFin(k, d._id); const { fin: f, master, invoiceFromMaster } = await get(k, d._id), out = [], viaMaster = k === 'house' && master && (await get('master', master.id)).invoiceFromMaster
  const houses = k === 'master' ? await col('house').find({ 'master.id': d._id, state: { $ne: 'Cancelled' } }).toArray() : []
  if (k === 'master' && !houses.length) out.push('no house shipment is attached')
  if (!f.charges && !viaMaster && (k !== 'master' || invoiceFromMaster)) out.push('there are no charges')
  if (state !== 'Job Close') return out
  const left = houses.filter(h => h.state !== 'Job Close').length; if (left) out.push(`${many(left, 'house shipment is', 'house shipments are')} not closed`)
  for (const [n, one, more] of [[f.uninvoiced, 'revenue charge is not on a pro forma', 'revenue charges are not on a pro forma'], [f.toApprove, 'pro forma is not approved', 'pro formas are not approved'], [f.notInvoiced, 'pro forma is not invoiced', 'pro formas are not invoiced'], [f.unbilled, 'cost charge is not billed', 'cost charges are not billed'], [f.toPost, 'vendor bill is not posted', 'vendor bills are not posted']]) if (n) out.push(many(n, one, more))
  return out
}

// ---------- credit limit ----------
export async function exposure(orgId) {
  const [docs, charges] = await Promise.all([col('proforma').find({ 'customer.id': orgId, booked: true, due: { $gt: 0 } }).sort({ date: 1 }).toArray(), col('charge').find({ kind: 'revenue', 'partner.id': orgId, proforma: null }).toArray()])
  const owed = sum(docs, d => (d.moveType === 'Credit Note' ? -d.due : d.due)), open = sum(charges, c => c.amount)
  return { owed, open, used: round(owed + open), oldest: docs.find(d => d.moveType !== 'Credit Note')?.date || null }
}
export async function checkCredit(ref, user, on, adding = 0) {
  if (!ref || await setting('creditCheck') !== 'Yes') return
  const o = await get('org', ref.id), e = await exposure(o._id), limit = num(o.creditLimit), days = num(o.creditDays)
  const why = o.creditHold ? 'is on credit hold' : limit && round(e.used + adding) > limit ? `would use ${round(e.used + adding)} of a credit limit of ${limit}` : days && e.oldest && e.oldest < addDays(today(), -days) ? `has an unpaid invoice from ${e.oldest}, older than the ${days} credit days` : null
  if (!why) return
  if (!may(user, 'Override credit limit')) throw new Fail(`${o.name} ${why}. Finance can change the limit, or someone with the extra right "Override credit limit" can book this.`, 403)
  await chat('org', o._id, user, 'log', `Credit limit overridden for ${on}: ${o.name} ${why}`)
}

// ---------- payments ----------
const SIDE = { proforma: ['Receipt', 'customer'], bill: ['Payment', 'vendor'] }
const isNote = d => /Note$/.test(d.moveType)
export async function applyPayment(k, id, amount, p, user) {
  const d = await get(k, id), a = num(amount); if (!d.booked) throw new Fail(`${d.ref} is not approved or posted yet`); if (a <= 0 || a > d.due) throw new Fail(`${d.ref}: enter an amount up to ${d.due}`)
  if (p.partner && d[SIDE[k][1]]?.id !== p.partner.id) throw new Fail(`${d.ref} belongs to ${d[SIDE[k][1]]?.name}, not ${p.partner.name}`)
  await set(k, d, user, { payments: [...(d.payments || []), { date: p.date, amount: a, reference: [p.ref, p.reference].filter(Boolean).join(' · '), meta: p._id }] }, `${p.ref}: ${a} ${isNote(d) ? 'refunded' : 'paid'}`)
}
// The Register Payment button on one invoice or bill.
export const payNow = k => async (d, { amount, date, reference, method }, user) => {
  const a = num(amount) || d.due, [dir, who] = SIDE[k]; if (a <= 0 || a > d.due) throw new Fail(`Enter an amount up to ${d.due}`); if (date > today()) throw new Fail('A payment cannot be dated in the future')
  const p = await create('payment', { direction: isNote(d) ? (dir === 'Receipt' ? 'Payment' : 'Receipt') : dir, partner: d[who], date: date || today(), amount: a, method: method || 'Bank transfer', reference, company: d.company, allocations: [{ [k]: link(d), amount: a }], state: 'Posted' }, user, { internal: true })
  await applyPayment(k, d._id, a, p, user); return say(a === d.due ? `Paid in full with ${p.ref}` : `${p.ref} registered, ${round(d.due - a)} still due`)
}
const sideOf = p => (p.direction === 'Payment' ? 'bill' : 'proforma')
const payment = {
  async postPayment(p, _, user) {
    if (!p.partner && !p.account) throw new Fail('Choose a customer or vendor, or an account for money without a job'); if (num(p.amount) <= 0) throw new Fail('Enter an amount above zero')
    if (p.method === 'Post-dated cheque' && !p.chequeDate) throw new Fail('Enter the cheque date'); const date = p.method === 'Post-dated cheque' ? p.chequeDate : p.date; if (date > today()) throw new Fail(`This can be posted from ${date}`)
    if (p.account && p.allocations?.length) throw new Fail('Choose either an account or documents to pay, not both'); if (p.allocated > p.amount) throw new Fail('The paid documents add up to more than the amount')
    const want = (p.allocations || []).filter(a => num(a.amount)); for (const a of want) if (!a.proforma === !a.bill) throw new Fail('Choose one invoice or one bill on every line')
    for (const [id, g] of Map.groupBy(want, a => (a.bill ? 'bill:' + a.bill.id : 'proforma:' + a.proforma.id))) { const [k, x] = id.split(':'), d = await get(k, x); if (!d.booked || sum(g, a => a.amount) > d.due) throw new Fail(`${d.ref}: only ${d.booked ? d.due : 0} can be paid`) } // check all before touching any
    await set('payment', p, user, { state: 'Posted', date }, 'Posted'); for (const a of want) await applyPayment(a.bill ? 'bill' : 'proforma', (a.bill || a.proforma).id, a.amount, { ...p, date }, user)
    return say(`${p.ref} posted`)
  },
  async allocatePayment(p, _, user) {
    const k = sideOf(p), docs = await col(k).find({ [SIDE[k][1] + '.id']: p.partner.id, booked: true, due: { $gt: 0 }, moveType: { $not: /Note$/ } }).sort({ dueDate: 1, _id: 1 }).toArray(), add = []; let left = p.unallocated
    for (const d of docs) { const a = Math.min(left, d.due); if (a <= 0) break; await applyPayment(k, d._id, a, { ...p, date: p.date > d.date ? p.date : d.date }, user); add.push({ [k]: link(d), amount: a }); left = round(left - a) }
    if (!add.length) throw new Fail(`${p.partner.name} has no open ${k === 'bill' ? 'bills' : 'invoices'}`)
    await set('payment', p, user, { allocations: [...(p.allocations || []), ...add] }, `Allocated to ${add.length} documents`); return say(`${round(p.unallocated - left)} allocated to ${many(add.length, 'document')}`)
  },
  async cancelPayment(p, _, user) {
    for (const k of ['proforma', 'bill']) for (const d of await col(k).find({ 'payments.meta': p._id }).toArray()) await set(k, d, user, { payments: d.payments.filter(x => x.meta !== p._id) }, `${p.ref} cancelled`)
    await set('payment', p, user, { state: 'Cancelled' }, 'Cancelled'); return say(`${p.ref} cancelled`)
  },
}
const journalEntry = {
  async postEntry(d, _, user) {
    const ls = d.lines || [], dr = sum(ls, l => l.debit), cr = sum(ls, l => l.credit); if (ls.length < 2 || !dr) throw new Fail('Add at least two lines with amounts')
    if (ls.some(l => !l.account)) throw new Fail('Choose an account on every line'); if (dr !== cr) throw new Fail(`Debit ${dr} and credit ${cr} must be equal`); if (d.reverseOn && d.reverseOn <= d.date) throw new Fail('The reverse date must be after the entry date')
    await set('journalEntry', d, user, { state: 'Posted' }, 'Posted'); return say(`${d.ref} posted`)
  }, cancelEntry: step('journalEntry', 'Cancelled'),
}
const interBranch = {
  async confirmBranch(d, _, user) { if (d.from.id === d.to.id) throw new Fail('Choose two different branches'); if (num(d.amount) <= 0) throw new Fail('Enter an amount above zero'); await set('interBranch', d, user, { state: 'Confirmed' }, 'Confirmed'); return say('Confirmed: owed by ' + d.to.name) },
  settleBranch: step('interBranch', 'Settled', () => ({ settledOn: today() })),
}

// ---------- CASS: the airline's own list of air waybills against our master shipments ----------
const awbKey = s => String(s || '').replace(/\D/g, '')
async function matchCass(d, awbs, user) {
  const masters = new Map((await col('master').find({ transportMode: 'AIR', mbl: { $ne: null } }).toArray()).map(m => [awbKey(m.mbl), m])), rows = []
  for (const a of awbs) {
    const m = masters.get(awbKey(a.number)), ours = m ? sum(await col('charge').find({ kind: 'cost', $or: [{ 'master.id': m._id }, { 'houseMaster.id': m._id, 'charge.name': /freight/i }] }).toArray(), c => c.amount) : null, diff = m ? round(num(a.amount) - ours) : null
    rows.push({ number: a.number, weight: a.weight, amount: a.amount, master: link(m), ours, diff, result: !m ? 'Not found' : Math.abs(diff) <= num(d.tolerance) ? 'Matched' : 'Different amount' })
  }
  await set('cass', d, user, { awbs: rows, state: rows.every(r => r.result === 'Matched') ? 'Matched' : 'Draft' }, `${rows.length} air waybills compared`)
  const n = r => rows.filter(x => x.result === r).length; return say(`${n('Matched')} matched, ${n('Different amount')} with a different amount, ${n('Not found')} not found`)
}
const cass = {
  async loadCass(d, { csv }, user) {
    const [head = [], ...body] = parseCsv(csv || ''), at = re => head.findIndex(h => re.test(h)), n = at(/awb|number/i), w = at(/weight/i), a = at(/amount|total/i); if (n < 0 || a < 0) throw new Fail('The file needs the columns AWB and Amount')
    const rows = body.map(r => ({ number: r[n], weight: num(r[w]), amount: num(String(r[a]).replace(/,/g, '')) })).filter(r => awbKey(r.number)); if (!rows.length) throw new Fail('No air waybills found in that file'); if (rows.length > 2000) throw new Fail('Load at most 2000 lines at a time')
    return matchCass(d, rows, user)
  }, matchCass: (d, _, user) => matchCass(d, d.awbs, user),
}

// ---------- milestones ----------
const LIVE = ['Loaded on vessel', 'Departed', 'Arrived'] // these are the same for a master and all its houses
async function withRequired(k, d) {
  const rules = (await col('milestoneRule').find({ level: k, active: true }).toArray()).filter(r => ['transportMode', 'shipmentType'].every(f => !r[f] || r[f] === d[f])), rows = [...(d.milestones || [])]; let n = 0
  for (const r of rules) {
    const due = d[r.from] && addDays(d[r.from], num(r.days)), i = rows.findIndex(m => m.event === r.name)
    if (i < 0) { rows.push({ event: r.name, due, owner: r.owner, public: true, description: 'Required' }); n++ } else if (due && !rows[i].adt && rows[i].due !== due) { rows[i] = { ...rows[i], due, owner: rows[i].owner || r.owner }; n++ }
  }
  return { rows, n }
}
prepare.push(async (k, d) => { if (MODELS[k].lines.milestones) d.milestones = (await withRequired(k, d)).rows })
export async function reach(k, d, event, user, place) { // marks a milestone as reached now
  const rows = d.milestones || [], i = rows.findIndex(m => m.event === event), at = now(); if (rows[i]?.adt) return
  await set(k, d, user, { milestones: i < 0 ? [...rows, { event, adt: at, place, public: true }] : rows.map((m, j) => (j === i ? { ...m, adt: at, place: m.place || place } : m)) }, `${event}`)
}
const requiredMilestones = k => async (d, _, user) => { const { rows, n } = await withRequired(k, d); if (!n) throw new Fail('No required milestone is missing. The rules are under Operations, Required Milestones.'); await set(k, d, user, { milestones: rows }, `${n} required milestones set`); return say(`${many(n, 'milestone')} set`) }
const liveOf = d => (d?.milestones || []).filter(m => LIVE.includes(m.event) && m.adt)
function mergeLive(from, to) {
  let rows = [...(to.milestones || [])], n = 0
  for (const m of liveOf(from)) { const i = rows.findIndex(x => x.event === m.event); if (i >= 0 && rows[i].adt) continue; n++; if (i < 0) rows.push({ event: m.event, edt: m.edt, adt: m.adt, place: m.place, public: true, description: `From ${from.ref}` }); else rows[i] = { ...rows[i], adt: m.adt, place: rows[i].place || m.place } }
  return n && rows
}
const SHARED = ['hblNo', 'hawbNo', 'transportMode', 'cargoType', 'etd', 'eta', 'atd', 'ata', 'vessel', 'voyageNo', 'shippingLine', 'airline', 'flightNo', 'containers', 'packages', 'dangerous', 'packs', 'grossWeight', 'netWeight', 'volume', 'volumetricWeight', 'chargeable', 'shipper', 'shipperAddress', 'consignee', 'consigneeAddress', 'deliveryAddress', 'customerRef', 'marks', 'milestones']
hooks.push(async (k, d, old) => {
  if (!['house', 'master'].includes(k) || !old || old === d) return
  const was = JSON.stringify(liveOf(old)), is = JSON.stringify(liveOf(d))
  if (was !== is && is !== '[]') {
    const others = k === 'house' ? (d.master ? [['master', await get('master', d.master.id)]] : []) : (await col('house').find({ 'master.id': d._id, state: { $ne: 'Cancelled' } }).toArray()).map(h => ['house', h])
    for (const [ok, o] of others) { const rows = mergeLive(d, o); if (rows) await set(ok, o, null, { milestones: rows }, `Milestones updated from ${d.ref}`) }
  }
  if (k === 'house' && d.sharedTo) { const patch = Object.fromEntries(SHARED.filter(f => JSON.stringify(old[f] ?? null) !== JSON.stringify(d[f] ?? null)).map(f => [f, d[f] ?? null])); if (Object.keys(patch).length) { const o = await col('house').findOne({ _id: d.sharedTo.id }); if (o && !['Job Close', 'Cancelled'].includes(o.state)) await set('house', o, null, patch, `Updated from branch job ${d.ref}`) } }
  if (k === 'house' && old.master?.id !== d.master?.id) await refreshFin('house', d._id)
})

// ---------- shipments: branches, transshipment, loading, papers ----------
export const newer = async (k, x) => (await col(k).find(x).sort({ etd: 1 }).limit(200).toArray())
export async function fetchLegs(d) {
  if (!d.originPort || !d.destinationPort) throw new Fail('Set the origin and destination port first'); const k = d.transportMode === 'AIR' ? 'air' : 'sailing', from = d.etd || today(), leg = s => ({ carrier: s.carrier, service: s.vessel?.name || s.name, voyage: s.voyageNumber || s.flightNumber, vessel: s.vessel, schedule: s, originPort: s.originPort, destinationPort: s.destinationPort, etd: s.etd?.slice(0, 10), eta: s.eta?.slice(0, 10) })
  const one = (a, b, on) => newer(k, { 'originPort.id': a, 'destinationPort.id': b, etd: { $gte: on } })
  if (!d.transPort) { const [s] = await one(d.originPort.id, d.destinationPort.id, from); if (!s) throw new Fail('No direct schedule found from the ETD on. Set a transshipment port to search two legs.'); return [leg(s)] }
  for (const a of await one(d.originPort.id, d.transPort.id, from)) { const [b] = await one(d.transPort.id, d.destinationPort.id, a.eta || a.etd); if (b) return [leg(a), leg(b)] }
  throw new Fail(`No schedule found with a connection in ${d.transPort.name}`)
}
const legs = k => async (d, _, user) => { const legs = await fetchLegs(d); await set(k, d, user, { legs, etd: legs[0].etd, eta: legs.at(-1).eta }, `${many(legs.length, 'leg')} taken from the schedules`); return say(`${legs.map(l => `${l.originPort.name} to ${l.destinationPort.name} on ${l.etd}`).join(', ')}`) }
const bare = ({ _id, ref, rev, display, state, fin, billing, closedOn, followers, createdAt, updatedAt, ...d }) => d
const PLACE = /^\s*(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)\s*$/
function km(a, b) { // great-circle distance
  const p = [a, b].map(x => PLACE.exec(x || '')?.slice(1).map(v => v * Math.PI / 180)); if (!p[0] || !p[1]) return null
  const [[y1, x1], [y2, x2]] = p, h = Math.sin((y2 - y1) / 2) ** 2 + Math.cos(y1) * Math.cos(y2) * Math.sin((x2 - x1) / 2) ** 2; return 2 * 6371 * Math.asin(Math.sqrt(h))
}
// ponytail: average factors (g CO2e per tonne-km, distance uplift). Replace with carrier data for audited reporting.
const CO2 = { SEA: [16, 1.4], AIR: [600, 1.05], ROA: [80, 1.25], RAIL: [25, 1.2], COU: [600, 1.1] }
export async function co2(d) {
  const ports = [d.originPort, d.transPort, d.destinationPort].filter(Boolean), docs = await Promise.all(ports.map(p => get('port', p.id))); let dist = 0
  for (let i = 1; i < docs.length; i++) { const x = km(docs[i - 1].coordinates, docs[i].coordinates); if (x === null) throw new Fail(`Set the coordinates of ${docs[i - 1].name} and ${docs[i].name} first (latitude, longitude)`); dist += x }
  if (docs.length < 2) throw new Fail('Set the origin and destination port first'); if (!num(d.grossWeight)) throw new Fail('Set the gross weight first')
  const [g, up] = CO2[d.transportMode] || CO2.SEA; return { km: Math.round(dist * up), kg: round(d.grossWeight / 1000 * dist * up * g / 1000) }
}
// Which boxes on an air waybill are still empty.
const AWB_NEEDS = { house: [['hawbNo', 'HAWB number'], ['shipper', 'shipper'], ['shipperAddress', 'shipper address'], ['consignee', 'consignee'], ['consigneeAddress', 'consignee address']], master: [['mbl', 'MAWB number'], ['shipper', 'shipper'], ['consignee', 'consignee']] }
const awbGaps = (k, d) => [...AWB_NEEDS[k], ['airline', 'airline'], ['flightNo', 'flight number'], ['etd', 'flight date'], ['originPort', 'origin airport'], ['destinationPort', 'destination airport'], ['packs', 'number of pieces'], ['grossWeight', 'gross weight'], ['chargeable', 'chargeable weight']].filter(([f]) => !d[f]).map(([, l]) => l)
const checkAwb = k => async d => { const gaps = awbGaps(k, d), haz = d.isHaz || d.dangerous?.length; if (haz && !d.sphCodes?.some(c => c.startsWith('DGR'))) gaps.push('special handling code DGR for dangerous goods'); if (gaps.length) throw new Fail(`Still missing: ${gaps.join(', ')}`); return say('All boxes the air waybill needs are filled in') }
const portCode = async p => (p ? (await get('port', p.id)).code?.slice(-3) : '')
const upper = s => String(s || '').toUpperCase().replace(/[^A-Z0-9 .,/-]/g, ' ').slice(0, 35)
const waybillNo = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
const sendEawb = k => async (d, _, user, again) => {
  await checkAwb(k)(d); const m = k === 'house' ? d.master && await get('master', d.master.id) : d; if (k === 'house' && !m?.mbl && !d.masterNo) throw new Fail('Attach a master shipment with a MAWB number first')
  const type = k === 'house' ? 'FHL' : 'FWB', mawb = m?.mbl || d.masterNo, [from, to] = await Promise.all([portCode(d.originPort), portCode(d.destinationPort)]), codes = (d.sphCodes || []).map(c => c.slice(0, 3))
  const body = k === 'house' ? [`FHL/4`, `MBI/${mawb}${from}${to}/T${d.packs}K${d.grossWeight}`, `HBS/${d.hawbNo}/${from}${to}/${d.packs}/K${d.grossWeight}//${upper(d.marks || 'EVENT EQUIPMENT')}`, ...(codes.length ? [`/${codes.join('/')}`] : []), `SHP/${upper(d.shipper?.name)}`, `/${upper(d.shipperAddress)}`, `CNE/${upper(d.consignee?.name)}`, `/${upper(d.consigneeAddress)}`]
    : [`FWB/16`, `${mawb}${from}${to}/T${d.packs}K${d.grossWeight}`, `FLT/${upper(d.flightNo)}/${d.etd.slice(8)}`, `RTG/${to}`, `SHP/${upper(d.shipper?.name)}`, `CNE/${upper(d.consignee?.name)}`, `RTD/1/P${d.packs}/K${d.grossWeight}/C Q/W${d.chargeable}`, ...(codes.length ? [`SPH/${codes.join('/')}`] : []), `ISU/${today()}`]
  const up = k === 'house' && d.master && await col('ediMessage').findOne({ 'master.id': d.master.id, type: 'FWB', state: 'Accepted', remoteId: { $ne: null } }, { sort: { _id: -1 } }), [prefix, serial] = k === 'house' ? [null, waybillNo(d.hawbNo)] : [mawb.slice(0, 3), waybillNo(mawb.slice(3))]
  return message(type, k, d, k === 'house' ? d.hawbNo : mawb, body.join('\n'), user, again, await linkFor(LINK.AWB, { company: d.company, carrier: d.airline }), { type: k === 'house' ? 'HOUSE' : 'MASTER', prefix, number: serial, from, to, shipper: d.shipper?.name, consignee: d.consignee?.name, packs: d.packs, weight: d.grossWeight, goods: d.marks || 'Event equipment', codes, masterId: up?.remoteId })
}
// Sends a message through its connection. Without a connection the answer is simulated and says so. again: an earlier message that is sent once more.
async function deliver({ type, name, at, content, ref, code }, lk, x, user, again) {
  if (!lk && again?.sentThrough) throw new Fail(`The connection ${again.sentThrough} is not active any more`)
  const m = again || await create('ediMessage', { type, name, ...at, content, state: 'Queued', answer: 'On its way' }, user, { internal: true }); let r
  try { r = lk ? await transmit(lk, x) : { state: 'Accepted', answer: `Simulated acceptance, reference ${ref || sha(content).slice(0, 12).toUpperCase()}`, ref, code } } catch (e) { if (!again) await col('ediMessage').deleteOne({ _id: m._id }); throw e } // nothing was sent
  await keep('ediMessage', m._id, { state: r.state, answer: r.answer, remoteId: r.state === 'Rejected' ? null : r.remoteId || null, sentThrough: lk?.code || null, content: r.content || [content, r.extra].filter(Boolean).join('\n\n') }, user, r.state)
  return { ...r, id: m._id, real: !!lk }
}
async function message(type, k, d, name, content, user, again, lk, x) {
  const r = await deliver({ type, name, at: { [k]: link(d) }, content }, lk, x, user, again), text = r.real ? `${type} for ${name}: ${r.state.toLowerCase()} by ${lk.name}. ${r.answer}` : `${type} for ${name} sent (simulated)`
  if (r.file) await db.collection('files').insertOne({ model: k, id: d._id, name: r.file.name.replace(/[\\/]/g, '-'), size: r.file.data.length, user: lk.name, at: new Date().toISOString(), data: new Binary(r.file.data) })
  await chat(k, d._id, user, 'log', text); return { open: `m/ediMessage/${r.id}`, message: r.real ? `${type}: ${r.state.toLowerCase()}` : `${type} created and accepted (simulated)` }
}
const readNumber = s => num(String(s || '').replace(/,/g, ''))
export const PACK = /(\d+)\s*(?:x\s*)?(cartons?|pallets?|cases?|crates?|boxes|box|drums?|packages?|pkgs?|flight cases?|bags?)\b(.*)/i
export function readPackages(text) {
  return String(text || '').split(/\r?\n/).map(l => PACK.exec(l)).filter(Boolean).map(([, count, type, rest]) => ({ count: +count, kind: type.toLowerCase().replace(/(boxe|case|crate|carton|pallet|drum|package|pkg|bag|flight case)s$/, '$1').replace('boxe', 'box').replace('pkg', 'package'), weight: readNumber(/([\d.,]+)\s*kgs?\b/i.exec(rest)?.[1]) || null, volume: readNumber(/([\d.,]+)\s*(?:cbm|m3|m³)/i.exec(rest)?.[1]) || null, marks: rest.replace(/[\d.,]+\s*(kgs?|cbm|m3|m³)/gi, '').replace(/[|;,\s-]+/g, ' ').trim().slice(0, 80) || null }))
}
const isoDate = s => { const a = /(\d{4})-(\d\d)-(\d\d)/.exec(s || ''); if (a) return a[0]; const b = /(\d{1,2})[/. -](\d{1,2}|[A-Za-z]{3})[a-z]*[/. -](\d{4})/.exec(s || ''); if (!b) return null; const m = Number.isNaN(+b[2]) ? 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(b[2].toLowerCase()) / 3 + 1 : +b[2]; return m >= 1 && m <= 12 && Number.isInteger(m) ? `${b[3]}-${String(m).padStart(2, '0')}-${b[1].padStart(2, '0')}` : null }
export function readInvoice(text) {
  const t = String(text || ''), rows = t.split(/\r?\n/).map(l => l.trim()).filter(Boolean), lines = []
  for (const l of rows) { if (/\b(sub ?total|total|vat|tax|gst|balance|amount due|invoice|date|due)\b/i.test(l)) continue; const m = /^(.*?[A-Za-z].*?)\s+(?:(\d+(?:\.\d+)?)\s+(?:x\s*)?([\d,]+(?:\.\d+)?)\s+)?([\d,]+\.\d{2})$/.exec(l); if (m) lines.push(m[2] ? { description: m[1], qty: +m[2], price: readNumber(m[3]), amount: readNumber(m[4]) } : { description: m[1], qty: 1, price: readNumber(m[4]), amount: readNumber(m[4]) }) }
  return { number: /invoice\s*(?:no\.?|number|#)?\s*[:#]?\s*([A-Z0-9][\w/-]*\d[\w/-]*)/i.exec(t)?.[1] || null, date: isoDate(rows.find(l => /date/i.test(l) && !/due/i.test(l))), due: isoDate(rows.find(l => /due/i.test(l))), total: readNumber(/^\s*(?:grand\s+)?total(?:\s+due)?\D*?([\d,]+\.\d{2})\s*$/im.exec(t)?.[1]) || null, lines }
}
const loadingOf = async (houses, containers) => { // first fit by volume, then by weight
  const types = new Map((await col('containerType').find().toArray()).map(t => [t._id, t])), bins = containers.map(c => { const t = types.get(c.type?.id); return { number: c.number, m3: num(t?.cubic) || num(c.teu || 1) * 28, kg: num(t?.maxWeight) || 21000 } }), rows = [], left = []
  for (const h of houses) for (const p of h.packages || []) { const v = num(p.volume), w = num(p.weight), b = bins.find(x => x.m3 >= v && x.kg >= w); if (b) { b.m3 -= v; b.kg -= w } else left.push(h.ref); rows.push({ ...p, house: link(h), number: b?.number || p.number || null }) }
  return { rows, left: [...new Set(left)] }
}
const readyWarehouse = async (p, d) => { if (!p.warehouse) throw new Fail('Choose a warehouse'); return get('warehouse', p.warehouse.id) }
export function groundRent(w, d, arrived, delivered) {
  const days = Math.max(0, Math.round((Date.parse(delivered) - Date.parse(arrived)) / 864e5) - num(w.freeDays)), boxes = unitsFor(d, 'Container'), per = { 'Per day': 1, 'Per day and container': boxes, 'Per day and m³': num(d.volume), 'Per day and 100 kg': num(d.grossWeight) / 100 }; let amount = 0
  for (const s of w.slabs || []) amount += Math.max(0, Math.min(days, num(s.toDay) || 9999) - Math.max(1, num(s.fromDay)) + 1) * num(s.rate) * (per[s.basis] ?? 1)
  return { days, amount: round(amount) }
}
const user_ = u => (u.api ? null : { id: u._id, name: u.name })
const trip = (by, d, user) => create('trip', { [by]: link(d), date: [d.etp, d.etd, today()].find(x => x && x >= today()) || today(), pickup: d.pickupAddress || d.origin?.name, delivery: d.deliveryAddress || d.consigneeAddress || d.destination?.name, company: d.company }, user, { internal: true })
const house = {
  async shareBranch(d, { company }, user) {
    if (!company) throw new Fail('Choose the destination branch'); if (d.company?.id === company.id) throw new Fail('Choose another branch than the one that owns this job')
    const n = await create('house', { ...bare(d), company, shipmentType: d.shipmentType === 'EXP' ? 'IMP' : d.shipmentType, master: null, quote: null, sharedFrom: link(d), sharedTo: null, salesAgent: null, date: today() }, user, { internal: true })
    await set('house', d, user, { sharedTo: link(n) }, `Shared with ${n.company.name} as ${n.ref}`); return { open: `m/house/${n._id}`, message: `${n.ref} created for ${n.company.name}. Later changes follow by themselves.` }
  },
  async onwardJob(d, _, user) {
    if (await col('house').countDocuments({ 'onwardFrom.id': d._id })) throw new Fail('An onward shipment already exists'); const l = d.legs?.[1] || {}, loc = await col('location').findOne({ name: d.transPort.name.replace(/ \(.*/, '') })
    const n = await create('house', { ...bare(d), originPort: d.transPort, origin: link(loc), originCountry: loc?.country || null, transPort: null, legs: d.legs?.slice(1) || [], onwardFrom: link(d), master: null, quote: null, hblNo: null, hawbNo: null, lrNo: null, masterNo: null, milestones: [], atd: null, ata: null, etd: l.etd || null, eta: l.eta || null, voyageNo: d.transportMode === 'SEA' ? l.voyage : null, flightNo: d.transportMode === 'AIR' ? l.voyage : null, vessel: null, date: today() }, user, { internal: true })
    return { open: `m/house/${n._id}`, message: `${n.ref} created from ${d.transPort.name}` }
  },
  checkAwb: checkAwb('house'), sendEawb: sendEawb('house'), requiredMilestones: requiredMilestones('house'), fetchLegs: legs('house'),
  async issueEbl(d, _, user, again) {
    const gaps = [['hblNo', 'House BL number'], ['shipper', 'shipper'], ['consignee', 'consignee'], ['originPort', 'port of loading'], ['destinationPort', 'port of discharge'], ['vessel', 'vessel'], ['packs', 'number of packages'], ['grossWeight', 'gross weight']].filter(([f]) => !d[f]).map(([, l]) => l); if (gaps.length) throw new Fail(`Still missing: ${gaps.join(', ')}`)
    const doc = { document: 'Negotiable FIATA Multimodal Transport Bill of Lading', number: d.hblNo, shipper: d.shipper.name, consignee: d.consignee.name, vessel: d.vessel.name, voyage: d.voyageNo, loading: d.originPort.name, discharge: d.destinationPort.name, packages: d.packs, grossWeightKg: d.grossWeight, containers: (d.containers || []).map(c => c.number).filter(Boolean), issued: today() }
    const lk = await linkFor(LINK.EBL, { company: d.company }), port = async p => { const x = await get('port', p.id); return { code: x.code, name: x.name, country: await country(x.country) } }, co = await homeOf(d) || await col('company').findOne()
    return message('FIATA eBL', 'house', d, d.hblNo, JSON.stringify({ ...doc, checksum: sha(JSON.stringify(doc)) }, null, 2), user, again, lk, lk && { d, agent: { name: co.name, address: co.address }, place: d.placeOfIssue?.name || co.name, from: await port(d.originPort), to: await port(d.destinationPort) })
  },
  async createTrip(d, _, user) { const t = await trip('house', d, user); return { open: `m/trip/${t._id}`, message: `${t.ref} created` } },
  async receiveStock(d, p, user) { const w = await readyWarehouse(p, d); const s = await create('storage', { warehouse: link(w), house: link(d), customer: d.customer, date: p.receivedOn || today(), name: `Cargo of ${d.ref}`, packs: d.packs, weight: d.grossWeight, volume: d.volume }, user, { internal: true }); return { open: `m/storage/${s._id}`, message: `Received into ${w.name}` } },
  async storageCharges(d, p, user) {
    const w = await readyWarehouse(p, d), from = p.arrivedOn || d.ata, to = p.deliveryOn || today(); if (!from) throw new Fail('Enter the date the cargo arrived'); if (to < from) throw new Fail('The delivery date cannot be before the arrival date')
    if (await col('charge').countDocuments({ 'house.id': d._id, description: { $regex: '^Ground rent' }, proforma: { $ne: null } })) throw new Fail('Ground rent was already invoiced on this shipment')
    const { days, amount } = groundRent(w, d, from, to), add = [[amount && `Ground rent ${w.name}, ${many(days, 'day')} after ${num(w.freeDays)} free days`, amount], [num(w.deliveryCharge) && `Delivery charge ${w.name}`, num(w.deliveryCharge)]].filter(x => x[0]); if (!add.length) throw new Fail('Nothing to charge: the cargo left within the free days')
    for (const c of await col('charge').find({ 'house.id': d._id, description: { $regex: '^(Ground rent|Delivery charge)' }, proforma: null }).toArray()) await col('charge').deleteOne({ _id: c._id })
    for (const [description, rate] of add) await create('charge', { kind: 'revenue', house: link(d), partner: d.customer, description, basis: 'Shipment', units: 1, rate }, user, { internal: true, quiet: true })
    return say(`${sum(add, a => a[1])} added for ${many(days, 'chargeable day')}`)
  },
  async co2(d, _, user) { const r = await co2(d); await set('house', d, user, { carbonEmission: r.kg }, `Carbon emission estimated: ${r.kg} kg CO2e over ${r.km} km`); return say(`About ${r.kg} kg CO2e over ${r.km} km`) },
  async readPacking(d, { text }, user) {
    const rows = readPackages(text); if (!rows.length) throw new Fail('No package lines found. A line needs a count and a kind, for example "4 pallets 820 kg 5.2 m3".'); const types = await col('packType').find().toArray()
    await set('house', d, user, { packages: [...(d.packages || []), ...rows.map(({ kind, ...r }) => ({ ...r, weightUnit: 'kg', volumeUnit: 'm³', type: link(types.find(t => t.name.toLowerCase().includes(kind.split(' ').at(-1)))) }))] }, `${rows.length} package lines read from a document`); return say(`${many(rows.length, 'package line')} added. Check them on the Packages tab.`)
  },
}
const master = {
  checkAwb: checkAwb('master'), sendEawb: sendEawb('master'), requiredMilestones: requiredMilestones('master'), fetchLegs: legs('master'),
  async planLoading(d, _, user) {
    const hs = await col('house').find({ 'master.id': d._id, state: { $ne: 'Cancelled' } }).toArray(); if (!hs.some(h => h.packages?.length)) throw new Fail('The attached houses have no package lines to plan'); if (!d.containers?.length) throw new Fail('Add the containers of this master first')
    const { rows, left } = await loadingOf(hs, d.containers); await set('master', d, user, { packages: rows }, 'House loading planned'); return say(left.length ? `Planned, but there is no room for all packages of ${left.join(', ')}` : `${many(rows.length, 'package line')} planned into ${many(d.containers.length, 'container')}`)
  },
}
const job = { requiredMilestones: requiredMilestones('job'), async createTrip(d, _, user) { const t = await trip('job', d, user); return { open: `m/trip/${t._id}`, message: `${t.ref} created` } } }
const onHouse = async (t, event, user) => { for (const k of ['house', 'job']) if (t[k]) await reach(k, await get(k, t[k].id), event, user, event === 'Delivered' ? t.delivery : t.pickup) }
const tripActions = {
  async dispatchTrip(t, _, user) { if (!t.truck && !t.transporter) throw new Fail('Choose a truck or a transporter first'); await set('trip', t, user, { state: 'Dispatched', dispatchedAt: now() }, 'Dispatched'); if (t.truck) await col('truckNumber').updateOne({ _id: t.truck.id }, { $set: { status: 'In Use' } }); await onHouse(t, 'Out for delivery', user); return say('Trip dispatched') },
  async deliverTrip(t, p, user) { await set('trip', t, user, { state: 'Delivered', deliveredAt: p.deliveredAt || now(), receivedBy: p.receivedBy }, `Delivered${p.receivedBy ? ` to ${p.receivedBy}` : ''}`); if (t.truck) await col('truckNumber').updateOne({ _id: t.truck.id }, { $set: { status: 'Available' } }); await onHouse(t, 'Delivered', user); return say('Trip delivered') },
  async cancelTrip(t, { reason }, user) { if (!reason) throw new Fail('Give a reason'); await set('trip', t, user, { state: 'Cancelled' }, `Cancelled: ${reason}`); if (t.truck) await col('truckNumber').updateOne({ _id: t.truck.id }, { $set: { status: 'Available' } }); return say('Trip cancelled') },
}

// ---------- GST and e-invoicing ----------
const EINVOICE = ['IN', 'SA', 'MY', 'PH', 'MX', 'BR'], homeOf = async d => (d.company ? get('company', d.company.id) : null)
// India: the place of supply decides between CGST + SGST, IGST and zero-rated export.
export async function taxRules(org, companyRef) {
  const co = companyRef && await get('company', companyRef.id); if (await country(co?.country) !== 'IN') return {}
  const abroad = org.country && await country(org.country) !== 'IN', same = org.stateName && co.stateName && org.stateName.id === co.stateName.id
  return { placeOfSupply: abroad ? null : org.stateName, gstTax: abroad || /Special Economic|Overseas/.test(org.gst || '') ? 'Zero-rated export' : same ? 'CGST + SGST' : 'IGST' }
}
export async function eCountryOf(d) { const c = await country((await homeOf(d))?.country); return EINVOICE.includes(c) ? c : null }
const xml = s => String(s ?? '').replace(/[<>&"']/g, c => `&#${c.charCodeAt(0)};`)
export const tlv = pairs => Buffer.concat(pairs.map((v, i) => { const b = Buffer.from(String(v)); return Buffer.concat([Buffer.from([i + 1, b.length]), b]) })).toString('base64')
const DIRECT = { IN: LINK.IN, MY: LINK.MY }
async function eInvoice(d, _, user, again) {
  const co = await homeOf(d), org = await get('org', d.customer.id), c = d.eCountry; if (!co.vat) throw new Fail(`Enter the tax number (VAT) of ${co.name} first`)
  if (c === 'IN' && d.gstTax !== 'Zero-rated export' && !org.vat) throw new Fail(`Enter the GST number of ${org.name} first`)
  const at = now(), base = { number: d.invoiceNo, date: d.invoicedOn, seller: { name: co.name, taxNumber: co.vat }, buyer: { name: org.name, taxNumber: org.vat || null }, lines: d.lines.map(l => ({ description: l.description || l.charge?.name, quantity: l.qty, price: l.price, amount: l.subtotal })), taxable: d.untaxed, tax: d.taxTotal, total: d.total }
  const y = +d.invoicedOn.slice(0, 4), m = +d.invoicedOn.slice(5, 7), fy = m > 3 ? `${y}-${String(y + 1).slice(2)}` : `${y - 1}-${String(y).slice(2)}`; let ref, code, body
  if (c === 'IN') { ref = sha(`${co.vat}${fy}${d.moveType === 'Credit Note' ? 'CRN' : 'INV'}${d.invoiceNo}`); body = JSON.stringify({ Irn: ref, SupplyType: d.gstTax === 'Zero-rated export' ? 'EXPWOP' : 'B2B', PlaceOfSupply: d.placeOfSupply?.name, Cgst: d.cgst, Sgst: d.sgst, Igst: d.igst, ...base }, null, 2); code = JSON.stringify({ Irn: ref, SellerGstin: co.vat, BuyerGstin: org.vat, DocNo: d.invoiceNo, DocDt: d.invoicedOn, TotInvVal: d.total }) }
  else if (c === 'SA') { code = tlv([co.name, co.vat, `${d.invoicedOn}T${at.slice(11, 16)}:00Z`, d.total.toFixed(2), d.taxTotal.toFixed(2)]); ref = sha(JSON.stringify(base)) } else { ref = sha(JSON.stringify(base)).slice(0, 26).toUpperCase(); code = ref }
  body ||= `<?xml version="1.0" encoding="UTF-8"?>\n<Invoice country="${c}">\n  <ID>${xml(d.invoiceNo)}</ID>\n  <IssueDate>${d.invoicedOn}</IssueDate>\n  <Supplier taxNumber="${xml(co.vat)}">${xml(co.name)}</Supplier>\n  <Customer taxNumber="${xml(org.vat)}">${xml(org.name)}</Customer>\n${base.lines.map((l, i) => `  <Line id="${i + 1}"><Description>${xml(l.description)}</Description><Quantity>${l.quantity}</Quantity><Price>${l.price}</Price><Amount>${l.amount}</Amount></Line>`).join('\n')}\n  <TaxTotal>${d.taxTotal}</TaxTotal>\n  <PayableAmount>${d.total}</PayableAmount>\n</Invoice>`
  const own = { id: co._id }, lk = (DIRECT[c] && await linkFor(DIRECT[c], { company: own })) || await linkFor(LINK.PROVIDER, { company: own, country: co.country }); if (!lk && !again && d.eStatus === 'Accepted (simulated)') throw new Fail('This e-invoice was already accepted (simulated). Add a connection to submit it for real.')
  const r = await deliver({ type: `E-invoice ${c}`, name: d.invoiceNo, at: { proforma: link(d), house: d.house, master: d.master }, content: body, ref, code }, lk, lk && await eDetails(d, co, org, c, base), user, again)
  await taxAnswer(d._id, r, user, c, at); return say(!r.real ? 'E-invoice prepared and accepted (simulated, no tax authority is connected)' : r.state === 'Rejected' ? `Not accepted. ${r.answer}` : r.answer)
}
// Portlane does not send the cancellation. For a registered invoice it is made at the authority, then confirmed here.
const unpaid = d => { if (d.paid || d.authorised) throw new Fail('This invoice has payments or credit notes. Correct it with a credit note instead.') }
const eCancel = {
  async requestECancel(d, { reason }, user) {
    if (!reason) throw new Fail('Give a reason'); unpaid(d); await set('proforma', d, user, { eStatus: 'Cancellation Requested', eBefore: d.eStatus, eCancelReason: reason }, `Cancellation of the e-invoice requested: ${reason}`)
    return say(d.eStatus === 'Accepted' ? 'Marked as requested. Now cancel it at the tax authority or your provider, then confirm it here.' : 'Cancellation requested (simulated)')
  },
  async callOffECancel(d, _, user) { await set('proforma', d, user, { eStatus: d.eBefore, eBefore: null, eCancelReason: null }, 'Cancellation of the e-invoice called off'); return say('Cancellation called off. The e-invoice stays valid.') },
  async confirmECancel(d, _, user) { unpaid(d); await set('proforma', d, user, { state: 'Cancel', eStatus: 'Cancelled', eCode: null }, `E-invoice and invoice cancelled: ${d.eCancelReason}`); await release('proforma', d, user); return say('Invoice cancelled, charges released') },
}
const taxAnswer = (id, r, user, c, at) => keep('proforma', id, { eStatus: r.real === false ? 'Accepted (simulated)' : r.state, eRef: r.state === 'Rejected' ? null : r.ref || null, eCode: r.state === 'Rejected' ? null : r.code || null, ...(at ? { eSentOn: at } : {}) }, user, `E-invoice for ${c}: ${r.real === false ? 'submitted (simulated)' : r.answer}`)
// Everything an authority or a provider asks for, with the tax rate and service code of every line.
async function eDetails(d, co, org, c, base) {
  const by = async (k, f) => new Map((await col(k).find({ _id: { $in: d.lines.map(l => l[f]?.id).filter(Boolean) } }).toArray()).map(x => [x._id, x])), [charges, taxes] = await Promise.all([by('chargeMaster', 'charge'), by('tax', 'tax')])
  const lines = d.lines.map(l => { const qty = num(l.qty) || 1, price = num(l.price); return { description: l.description || l.charge?.name || 'Service', name: l.charge?.name, qty, price: Math.abs(qty * price - l.subtotal) < 0.01 ? price : Math.round(l.subtotal / qty * 1000) / 1000, amount: l.subtotal, rate: num(taxes.get(l.tax?.id)?.rate), hsn: charges.get(l.charge?.id)?.hsn } })
  const per = async name => { if (!d.currency || d.currency.name === name) return 1; const [from, to] = await Promise.all([get('currency', d.currency.id), col('currency').findOne({ name })]); if (!to) throw new Fail(`Add the currency ${name} with its rate first`); return rateOn(to, d.invoicedOn) / rateOn(from, d.invoicedOn) }
  const original = d.reversalOf ? await get('proforma', d.reversalOf.id) : null, buyerCountry = await country(org.country) || c
  return { d, co, org, lines, original, country: buyerCountry, fx: c === 'IN' ? await per('INR') : 1, myr: c === 'MY' ? await per('MYR') : 1,
    plain: { version: 1, country: c, type: d.moveType === 'Credit Note' ? 'credit_note' : 'invoice', currency: d.currency?.name || null, originalNumber: original?.invoiceNo || null, originalReference: original?.eRef || null, ...base, seller: { ...base.seller, address: co.address, registrationNumber: co.registrationNo || null, country: c }, buyer: { ...base.buyer, address: org.address, city: org.city, registrationNumber: org.registrationNo || null, country: buyerCountry }, lines: lines.map(({ name, hsn, rate, qty, ...l }) => ({ ...l, quantity: qty, taxRate: rate, serviceCode: hsn || null })) } }
}
// What came back later for a message that was still being checked.
async function answerFor(m, user) {
  const r = await checkMessage(m); if (!r) return null; await keep('ediMessage', m._id, { state: r.state, answer: r.answer, ...(r.state === 'Rejected' ? { remoteId: null } : {}) }, user, r.state)
  if (m.proforma) await taxAnswer(m.proforma.id, r, user, m.type.slice(-2)); return r
}
chores.push(async () => { for (const m of await col('ediMessage').find({ state: 'Queued', remoteId: { $ne: null }, createdAt: { $gt: `${addDays(today(), -3)}` } }).sort({ _id: -1 }).limit(20).toArray()) await answerFor(m, null).catch(e => { if (!e.status) console.error(e) }) })
const AGAIN = { FHL: (m, u) => again('house', m, u, sendEawb('house')), FWB: (m, u) => again('master', m, u, sendEawb('master')), 'FIATA eBL': (m, u) => again('house', m, u, house.issueEbl) }
const again = async (k, m, user, fn) => fn(await get(k, m[k].id), {}, user, m)
const ediMessage = {
  async checkMessage(m, _, user) { const r = await answerFor(m, user); return say(r ? r.answer : 'Still being checked there. Portlane asks again every minute.') },
  async resend(m, _, user) { const r = m.proforma ? await again('proforma', m, user, eInvoice) : AGAIN[m.type] ? await AGAIN[m.type](m, user) : null; if (!r) throw new Fail('This message cannot be sent again. Create it again from its invoice.'); return say(r.message) },
}
const bill = { async readBill(d, { text }, user) {
  const r = readInvoice(text); if (!r.lines.length) throw new Fail('No invoice lines found. Each line needs a description and an amount such as 120.00.'); const all = await col('chargeMaster').find().toArray(), words = s => new Set(String(s).toLowerCase().match(/[a-z]{3,}/g))
  const chargeFor = s => { const w = words(s); return link(all.map(c => [c, [...words(c.name)].filter(x => w.has(x)).length]).filter(x => x[1]).sort((a, b) => b[1] - a[1])[0]?.[0]) }
  const n = await set('bill', d, user, { reference: r.number || d.reference, ...(r.date ? { date: r.date } : {}), ...(r.due ? { dueDate: r.due } : {}), toCheck: true, lines: [...(d.lines || []), ...r.lines.map(l => ({ charge: chargeFor(l.description), description: l.description, qty: l.qty, price: l.price }))] }, `${r.lines.length} lines read from a document`)
  return say(`${many(r.lines.length, 'line')} read${r.total && Math.abs(r.total - n.total) > 0.01 ? `. The document total is ${r.total}, this bill is ${n.total}: check the lines and the tax` : ''}`)
} }

// ---------- organizations ----------
const org = {
  async setCredit(d, p, user) {
    if (user.role !== 'Finance' && !may(user, 'Set credit limits')) throw new Fail('Only finance, or someone with the extra right "Set credit limits", can change this', 403); if (num(p.creditLimit) < 0 || num(p.creditDays) < 0) throw new Fail('Enter zero or more')
    await set('org', d, user, { creditLimit: p.creditLimit ?? d.creditLimit, creditDays: p.creditDays ?? d.creditDays, creditHold: !!p.creditHold }, 'Credit terms changed'); return say('Credit terms saved')
  },
  async anonymise(d, _, user) {
    if (user.role !== 'Administrator') throw new Fail('Only an administrator can erase personal data', 403); const name = `Erased contact ${d._id}`, clear = Object.fromEntries(['address', 'city', 'email', 'phone', 'mobile', 'fax', 'website', 'contactPerson', 'jobPosition', 'registrationNo', 'uen', 'vat', 'notes', 'personTitle'].map(f => [f, null]))
    await update('org', d._id, { ...clear, name, addresses: [], banks: [] }, null, { internal: true, note: 'Personal data erased' }); await col('savedMethod').deleteMany({ 'org.id': d._id }); await db.collection('chatter').deleteMany({ model: 'org', id: d._id }); await db.collection('files').deleteMany({ model: 'org', id: d._id })
    for (const m of Object.values(MODELS)) if (!['proforma', 'bill', 'payment', 'journalEntry'].includes(m.key)) for (const f of Object.values(m.fields)) if (f.type === 'rel' && f.opt === 'org') await col(m.key).updateMany({ [f.key + '.id']: d._id }, { $set: { [f.key + '.name']: name, ...(m.fields[f.key + 'Address'] ? { [f.key + 'Address']: null } : {}), ...(f.key === 'customer' && m.fields.contactPerson ? { contactPerson: null, email: null, telephone: null, mobile: null } : {}) } })
    await audit('Personal data erased', name, user.name); return say('Personal data erased. Invoices, bills and payments keep the name because tax law requires them.')
  },
}

// ---------- integration ----------
const reminder = r => ({ reminders: num(r.reminders) + 1, lastReminder: today() })
export const MORE = {
  house, master, job, payment, journalEntry, interBranch, cass, trip: tripActions, org, bill, proforma: { eInvoice, ...eCancel },
  storage: { async releaseStock(d, p, user) { const on = p.releasedOn || today(); if (on < d.date) throw new Fail('The release date cannot be before the date it was received'); await set('storage', d, user, { state: 'Released', releasedOn: on, releasedTo: p.releasedTo }, 'Released'); return say('Stock released') } },
  rateRequest: { async remindVendor(r, _, user) { await set('rateRequest', r, user, reminder(r), `Reminder ${num(r.reminders) + 1} sent to ${r.agent?.name} (email simulated)`); return say(`Reminder sent to ${r.agent?.name} (email simulated)`) } },
  ediMessage, connection: { async testLink(d, _, user) { await testLink(d); await audit('Connection tested', d.name, user.name); return say(`${d.name} works`) } },
  reportSchedule: { async runSchedule(d, _, user) { const r = await runSchedule(d, user); return { open: `m/downloadReport/${r._id}`, message: `${r.sent}. The file is under Download Report.` } } },
  apiKey: { async newKey(d, _, user) { const key = `plk_${randomBytes(24).toString('base64url')}`; await set('apiKey', d, user, { hint: key.slice(0, 9) }, 'New key generated'); await col('apiKey').updateOne({ _id: d._id }, { $set: { keyHash: sha(key) } }); await audit('API key generated', d.name, user.name); return { message: 'Key generated', secret: key } } },
  webhook: {
    async newSecret(d, _, user) { const secret = `whs_${randomBytes(24).toString('base64url')}`; await col('webhook').updateOne({ _id: d._id }, { $set: { secret } }); await audit('Webhook secret changed', d.name, user.name); return { message: 'Secret generated', secret } },
    async testHook(d) { const r = await sendHook(d, { event: 'Test', model: d.model, at: now() }); if (!r.ok) throw new Fail(`The address did not accept the message: ${r.status}`); return say(`Delivered: ${r.status}`) },
  },
}
