// Buttons that came from the last round of additions: post-dated cheques, transfers and refunds,
// assets and deferrals, tariff tools, schedule lookups and sharing master charges over houses.
import { randomBytes } from 'node:crypto'
import { MEASURE } from '../shared/schema.js'
import { LINE, release, runAction } from './actions.js'
import { col, db } from './db.js'
import { Fail, addDays, chat, create, get, guardLock, kg, link, m3, now, num, remove, round, today, unitsFor, update } from './core.js'
import { MORE, applyPayment, fetchLegs } from './features.js'
import { chores } from './jobs.js'
import { targetActual } from './reports.js'
import { resetLink } from './reset.js'
import { dress } from './setup.js'

const set = (k, d, user, patch, note) => update(k, d._id, patch, user, { internal: true, note })
const say = message => ({ message })
const flag = (k, patch, note) => async (d, _, user) => { await set(k, d, user, patch, note); return say(note) }
const SIDE = { proforma: ['Receipt', 'customer', 'Credit Note'], bill: ['Payment', 'vendor', 'Debit Note'] }

// ---------- payments ----------
const free = async p => { // no refund and no transfer hangs on this payment
  if (num(p.refunded)) throw new Fail(`${p.ref} was refunded. Cancel the refund first.`)
  await guardLock('payment', { ...p, state: 'Draft' }, p) // before any invoice is touched
}
async function undo(p, state, user) {
  await free(p)
  for (const k of ['proforma', 'bill']) for (const d of await col(k).find({ 'payments.meta': p._id }).toArray()) await set(k, d, user, { payments: d.payments.filter(x => x.meta !== p._id) }, `${p.ref} ${state === 'Draft' ? 'set back to draft' : 'cancelled'}`)
  if (p.refundOf) { const o = await get('payment', p.refundOf.id); await set('payment', o, user, { refunded: round(num(o.refunded) - p.amount) }, `Refund ${p.ref} taken back`) }
  for (const c of await col('pdc').find({ 'payment.id': p._id, state: 'Done' }).toArray()) await set('pdc', c, user, { state: 'Bounced', reason: `${p.ref} was taken back` }, `${p.ref} was taken back`)
  await set('payment', p, user, { state }, state === 'Draft' ? 'Reset to draft' : 'Cancelled')
}
const payment = {
  async postPayment(p, form, user) {
    if (p.direction !== 'Internal Transfer') return MORE.payment.postPayment(p, form, user)
    if (!p.journal || !p.toJournal || p.journal.id === p.toJournal.id) throw new Fail('Choose two different bank or cash journals for a transfer'); if (num(p.amount) <= 0) throw new Fail('Enter an amount above zero')
    if (p.allocations?.length) throw new Fail('A transfer cannot pay invoices or bills'); if (p.date > today()) throw new Fail(`This can be posted from ${p.date}`)
    await set('payment', p, user, { state: 'Posted' }, 'Posted'); return say(`${p.ref} posted`)
  },
  async cancelPayment(p, _, user) { await undo(p, 'Cancelled', user); return say(`${p.ref} cancelled`) },
  async draftPayment(p, _, user) { if (p.refundOf) throw new Fail('A refund can only be cancelled'); await undo(p, 'Draft', user); return say(`${p.ref} is a draft again`) },
  async refundPayment(p, { amount, date, reason }, user) {
    const a = num(amount) || p.unallocated; if (a <= 0 || a > p.unallocated) throw new Fail(`Enter an amount up to ${p.unallocated}, the part that is not on an invoice or bill`); if (date > today()) throw new Fail('A refund cannot be dated in the future')
    const r = await create('payment', { direction: p.direction === 'Receipt' ? 'Payment' : 'Receipt', partner: p.partner, date: date || today(), amount: a, method: p.method, journal: p.journal, currency: p.currency, company: p.company, reference: reason || `Refund of ${p.ref}`, refundOf: link(p), state: 'Posted' }, user, { internal: true })
    await set('payment', p, user, { refunded: round(num(p.refunded) + a) }, `${a} refunded with ${r.ref}`); return { open: `m/payment/${r._id}`, message: `${a} refunded` }
  },
  markSent: flag('payment', { sent: true }, 'Marked as sent'), unmarkSent: flag('payment', { sent: false }, 'No longer marked as sent'), matchBank: flag('payment', { matched: true }, 'Matched with the bank statement'), unmatchBank: flag('payment', { matched: false }, 'Bank match removed'),
}

// ---------- post-dated cheques: nothing is in the accounts until the bank has cleared the cheque ----------
const pdc = {
  depositPdc: flag('pdc', { state: 'Deposited', reason: null }, 'Deposited at the bank'),
  async donePdc(c, { clearingDate }, user) {
    const on = clearingDate || today(); if (on > today()) throw new Fail('The clearing date cannot be in the future'); if (on < c.chequeDate) throw new Fail(`The bank cannot clear this cheque before ${c.chequeDate}`)
    const allocations = []; let left = c.amount
    for (const l of c.allocations || []) { const k = l.bill ? 'bill' : 'proforma'; if (!l[k]) continue; const d = await get(k, l[k].id), a = Math.min(left, num(l.amount) || d.due, d.booked ? d.due : 0); if (a > 0) { allocations.push({ [k]: link(d), amount: a }); left = round(left - a) } } // an invoice may have been paid in another way since
    const p = await create('payment', { direction: c.direction, partner: c.partner, date: on, amount: c.amount, method: 'Cheque', chequeNo: c.chequeNo, chequeDate: c.chequeDate, reference: `Cheque ${c.chequeNo}`, journal: c.journal, currency: c.currency, company: c.company, allocations }, user, { internal: true })
    try { await MORE.payment.postPayment(p, {}, user) } catch (e) { await col('payment').deleteOne({ _id: p._id, state: 'Draft' }); throw e }
    await set('pdc', c, user, { state: 'Done', clearingDate: on, payment: link(p) }, `Cleared, booked as ${p.ref}`); return say(`Cleared and booked as ${p.ref}`)
  },
  async returnPdc(c, { reason }, user) { if (!reason) throw new Fail('Give a reason'); await set('pdc', c, user, { state: 'Returned', reason }, `Returned: ${reason}`); return say('Cheque returned') },
  async bouncePdc(c, { reason }, user) { if (!reason) throw new Fail('Give a reason'); await set('pdc', c, user, { state: 'Bounced', reason }, `Bounced: ${reason}`); return say('Marked as bounced. Deposit it again, or return it.') },
}
const pdcPay = k => async (d, { amount, chequeNo, chequeDate, chequeRef }, user) => {
  const a = num(amount) || d.due; if (a <= 0 || a > d.due) throw new Fail(`Enter an amount up to ${d.due}`); if (!chequeNo || !chequeDate) throw new Fail('Enter the cheque number and the cheque date')
  const c = await create('pdc', { direction: SIDE[k][0], partner: d[SIDE[k][1]], amount: a, currency: d.currency, company: d.company, chequeNo, chequeDate, chequeRef, date: today(), allocations: [{ [k]: link(d), amount: a }] }, user, { internal: true })
  await chat(k, d._id, user, 'log', `Post-dated cheque ${chequeNo} for ${a} registered as ${c.ref}`); return { open: `m/pdc/${c._id}`, message: `${c.ref} registered. The document stays open until the cheque clears.` }
}

// ---------- invoices and bills ----------
// Uses what the partner already paid, or was credited, to settle this document.
const adjustDoc = k => async (doc, _, user) => {
  const [direction, who, note] = SIDE[k], partner = doc[who], used = []; let d = doc
  for (const p of await col('payment').find({ state: 'Posted', direction, 'partner.id': partner.id, unallocated: { $gt: 0 } }).sort({ date: 1 }).toArray()) {
    const a = Math.min(d.due, p.unallocated); if (a <= 0) break
    await applyPayment(k, d._id, a, { ...p, date: p.date > d.date ? p.date : d.date }, user); await set('payment', p, user, { allocations: [...(p.allocations || []), { [k]: link(d), amount: a }] }, `${a} used on ${d.ref}`); used.push(p.ref); d = await get(k, d._id)
  }
  for (const n of await col(k).find({ [who + '.id']: partner.id, moveType: note, booked: true, due: { $gt: 0 } }).toArray()) {
    const a = Math.min(d.due, n.due); if (a <= 0) break
    for (const [x, other] of [[d, n], [n, d]]) await set(k, x, user, { payments: [...(x.payments || []), { date: today(), amount: a, reference: other.ref }] }, `${a} settled with ${other.ref}`); used.push(n.ref); d = await get(k, d._id)
  }
  if (!used.length) throw new Fail(`${partner.name} has no open payments or ${note.toLowerCase()}s`); return say(`Settled with ${used.join(', ')}. ${d.due} still due.`)
}
// Charges added to the job after this document was made.
const addCharges = (k, kind) => async (d, _, user) => {
  if (d.state !== (k === 'bill' ? 'Draft' : 'To Approve')) throw new Fail('Only an open document can take more charges')
  const by = ['house', 'master', 'job'].find(x => d[x]), who = d[SIDE[k][1]]; if (!by) throw new Fail('Link this document to a shipment or service job first')
  const job = await get(by, d[by].id), cs = (await col('charge').find({ [by + '.id']: job._id, kind, [k]: null }).toArray()).filter(c => (c.partner?.id ?? (kind === 'revenue' ? job.customer?.id : null)) === who?.id)
  if (!cs.length) throw new Fail(`${job.ref} has no other open charges for ${who?.name || 'this partner'}`)
  await set(k, d, user, { lines: [...(d.lines || []), ...await dress(k, d, cs.map(LINE), user)] }, `${cs.length} charges added from ${job.ref}`); for (const c of cs) await update('charge', c._id, { [k]: link(d) }, user, { internal: true }); return say(`${cs.length} charge${cs.length > 1 ? 's' : ''} added`)
}
const refuse = (k, state) => async (d, { reason }, user) => { if (!reason) throw new Fail('Give a reason'); if (d.paid) throw new Fail(`${d.ref} has payments`); await release(k, d, user); await set(k, d, user, { state, rejectReason: reason }, `Rejected: ${reason}`); return say('Rejected, charges released') }

// ---------- shipments ----------
const need = x => { if (!x) throw new Fail('Choose or enter a container number'); return x }
const boxes = k => ({
  async assignContainer(d, { container, type, sealNumber }, user) {
    const c = await get('containerNumber', need(container).id), rows = [...(d.containers || [])], kind = type || c.type; if (rows.some(r => r.number === c.name)) throw new Fail(`${c.name} is already on this shipment`)
    const i = rows.findIndex(r => !r.number && (!kind || !r.type || r.type.id === kind.id)), t = kind && await get('containerType', kind.id), row = { ...rows[i], number: c.name, count: 1, type: link(t) || rows[i]?.type, sealNumber: sealNumber || rows[i]?.sealNumber, teu: t?.teu ?? rows[i]?.teu }
    if (i >= 0 && num(rows[i].count) > 1) rows.splice(i, 1, row, { ...rows[i], count: rows[i].count - 1 }); else if (i >= 0) rows[i] = row; else rows.push(row) // one of several planned containers gets its number
    await set(k, d, user, { containers: rows }, `Container ${c.name} assigned`); return say(`${c.name} assigned`)
  },
  async fetchService(d, _, user) {
    const [l] = await fetchLegs(d), last = (await fetchLegs(d)).at(-1), air = d.transportMode === 'AIR', patch = { ...(air ? { flightNo: l.voyage, airline: l.carrier } : { voyageNo: l.voyage, vessel: l.vessel, shippingLine: l.carrier }), etd: l.etd, eta: last.eta }
    await set(k, d, user, Object.fromEntries(Object.entries(patch).filter(x => x[1])), `${air ? 'Flight' : 'Voyage'} ${l.voyage || l.service} taken from the schedules`); return say(`${air ? 'Flight' : 'Voyage'} ${l.voyage || l.service}, ETD ${l.etd}`)
  },
})
const openHouses = m => col('house').find({ 'master.id': m._id, state: { $ne: 'Cancelled' } }).sort({ _id: 1 }).toArray(), filled = o => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v !== null && v !== undefined && v !== ''))
// Containers and packages of the houses go on the master. A box that several houses share becomes one line with the weights added up.
async function fetchHouses(m, _, user) {
  const houses = await openHouses(m); if (!houses.length) throw new Fail('Attach house shipments first')
  const own = new Map((m.containers || []).filter(c => c.number).map(c => [c.number, c])), containers = [], packages = houses.flatMap(h => (h.packages || []).map(p => ({ ...p, house: link(h) })))
  for (const h of houses) for (const c of h.containers || []) {
    const twin = c.number && containers.find(x => x.number === c.number)
    if (twin) Object.assign(twin, { weight: round(kg(twin) + kg(c)), weightUnit: 'kg', volume: round(m3(twin) + m3(c)), volumeUnit: 'm³', house: twin.house?.id === h._id ? twin.house : null }); else containers.push({ ...filled(own.get(c.number)), ...filled(c), house: link(h) }) // the master keeps what the house left empty, such as a seal
  }
  if (!containers.length && !packages.length) throw new Fail('The house shipments have no containers or packages')
  const blank = Object.fromEntries(['voyageNo', 'vessel', 'shippingLine', 'flightNo', 'airline', 'originCountry', 'origin', 'originPort', 'destinationCountry', 'destination', 'destinationPort', 'etd', 'eta'].filter(f => !m[f]).map(f => [f, houses.find(h => h[f])?.[f]]).filter(x => x[1]))
  await set('master', m, user, { ...blank, containers, packages }, `Containers and packages fetched from ${houses.length} house shipments`); return say(`${containers.length} container and ${packages.length} package lines fetched from ${houses.length} house shipment${houses.length > 1 ? 's' : ''}`)
}
// The master number is kept on each house as its MBL or MAWB reference.
async function sendMbl(m, houses, user) {
  if (!m.mbl) throw new Fail(`${m.ref} has no MBL or MAWB number yet`); let n = 0
  for (const h of houses) { const f = { SEA: 'mblRef', AIR: 'mawbRef' }[h.transportMode]; if (f && h[f] !== m.mbl) { await set('house', h, user, { [f]: m.mbl }, `${f === 'mblRef' ? 'MBL' : 'MAWB'} ${m.mbl} taken from ${m.ref}`); n++ } }
  return say(n ? `${m.mbl} set on ${n} house shipment${n > 1 ? 's' : ''}` : 'The number is already up to date')
}
// Shares each open charge of the master over its houses. The last house takes the rounding difference.
async function adjustCharges(m, { kind, ratio }, user) {
  if (!kind || !ratio) throw new Fail('Choose the charges and the ratio'); if (m.invoiceFromMaster && kind === 'revenue') throw new Fail('This master invoices its houses itself')
  const houses = await col('house').find({ 'master.id': m._id, state: { $nin: ['Cancelled', 'Job Close'] } }).sort({ _id: 1 }).toArray(), charges = await col('charge').find({ 'master.id': m._id, kind, proforma: null, bill: null }).toArray(); if (!houses.length) throw new Fail('Attach open houses first'); if (!charges.length) throw new Fail(`There are no open ${kind} charges on this master`)
  const by = MEASURE[ratio] ?? ratio, size = h => ({ 'Chargeable Weight': h.chargeable, 'Gross Weight': h.grossWeight, Volume: h.volume, TEU: h.teu, Package: h.packs, Container: unitsFor(h, 'Container') }[by]), parts = houses.map(h => (['Equal Shares', 'Shipment'].includes(by) ? 1 : num(size(h)))), all = parts.reduce((a, b) => a + b, 0); if (!all) throw new Fail(`The houses have no ${ratio.toLowerCase()}`)
  for (const c of charges) {
    let left = c.amount; const last = parts.findLastIndex(Boolean)
    for (const [i, h] of houses.entries()) { if (!parts[i]) continue; const a = i === last ? left : round(c.amount * parts[i] / all); left = round(left - a); if (a) await create('charge', { kind, charge: c.charge, description: c.description, partner: kind === 'revenue' ? h.customer : c.partner, basis: 'Shipment', units: 1, rate: a, exRate: 1, tax: c.tax, ppcc: c.ppcc, house: link(h) }, user, { internal: true, quiet: true }) }
    await remove('charge', c._id, user)
  }
  await chat('master', m._id, user, 'log', `${charges.length} ${kind} charges shared over ${houses.length} houses by ${ratio}`); return say(`${charges.length} charge${charges.length > 1 ? 's' : ''} shared over ${houses.length} houses`)
}

// ---------- tariffs ----------
const tariff = (k, price) => ({
  async fetchCharges(t, _, user) {
    const have = new Set((t.charges || []).map(c => c.charge?.id)), add = (await col('chargeMaster').find({ variantOf: null }).sort({ _id: 1 }).toArray()).filter(c => (!c.mode || !t.transportMode || c.mode === t.transportMode) && !have.has(c._id)); if (!add.length) throw new Fail('Every matching charge is already on this tariff')
    await set(k, t, user, { charges: [...(t.charges || []), ...add.map(c => ({ charge: link(c), rate: c[price], basis: c.basis, active: true }))] }, `${add.length} charges added from the charge master`); return say(`${add.length} charges added`)
  },
  async clearCharges(t, _, user) { if (!t.charges?.length) throw new Fail('This tariff has no charges'); await set(k, t, user, { charges: [] }, 'All charges removed'); return say('All charges removed') },
})

const asset = {
  async computeAsset(a, _, user) { await set('asset', a, user, {}, 'Lines computed'); return say('Lines computed') },
  async confirmAsset(a, _, user) { const d = await set('asset', a, user, { state: 'Running' }, 'Confirmed'); return say(`Confirmed. ${d.posted} of ${d.schedule.length} entries are in the accounts.`) },
  async draftAsset(a, _, user) { await set('asset', a, user, { state: 'Draft' }, 'Set to draft'); return say('Entries taken out of the accounts') },
  async cancelAsset(a, _, user) { await set('asset', a, user, { state: 'Cancelled' }, 'Cancelled'); return say('Cancelled') },
}
// Keeps the book value and the number of entries current; the reports work from the dates themselves.
chores.push(async () => { for (const a of await col('asset').find({ state: 'Running', schedule: { $elemMatch: { posted: false, date: { $lte: today() } } } }).toArray()) await set('asset', a, null, {}, 'Entries due today were booked') })

const target = { async recompute(t, _, user) {
  if (!t.months?.length) throw new Fail('Generate the monthly target lines first'); const months = [...new Set(t.months.map(m => m.period))], by = await targetActual(t, months)
  await set('target', t, user, { months: t.months.map(m => ({ ...m, actual: by[months.indexOf(m.period)][m.param] })) }, 'Actual values computed again'); return say('Actual values are up to date')
} }
const quote = { async fetchSchedule(q, _, user) {
  const legs = await fetchLegs(q), air = q.transportMode === 'AIR', days = (a, b) => (a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 864e5) : null), row = l => ({ carrier: l.carrier, originPort: l.originPort, destinationPort: l.destinationPort, serviceName: l.schedule.serviceName || l.service, ttDays: days(l.etd, l.eta) })
  await set('quote', q, user, { ...(air ? { addFlight: true, flightPlans: legs.map(l => ({ ...row(l), flightNumber: l.voyage, aircraftType: l.schedule.aircraftType, etd: l.etd && `${l.etd}T00:00`, eta: l.eta && `${l.eta}T00:00` })) } : { addVessel: true, vesselPlans: legs.map(l => ({ ...row(l), vessel: l.vessel, voyageNumber: l.voyage, siCutoff: l.schedule.siCutoff })) }), carrier: q.carrier || legs[0].carrier, transitDays: days(legs[0].etd, legs.at(-1).eta) }, 'Schedule imported')
  return say(`${legs.length === 1 ? 'Direct service' : 'Service with one transshipment'} on ${legs[0].etd} added`)
} }

// ---------- exchange rates of the European Central Bank ----------
// A public file without a key; nothing about the company is sent. It gives units per euro, we keep units per dollar.
export async function readRates(xml, user) {
  const eur = new Map([['EUR', 1], ...[...xml.matchAll(/currency=['"](\w{3})['"] rate=['"]([\d.]+)['"]/g)].map(m => [m[1], +m[2]])]), usd = eur.get('USD'), date = /time=['"](\d{4}-\d\d-\d\d)['"]/.exec(xml)?.[1]; if (!usd || !date) throw new Fail('The rate file could not be read')
  const missing = []; let done = 0
  for (const c of await col('currency').find({ active: { $ne: false }, autoRate: { $ne: false }, useFixed: { $ne: true } }).toArray()) { const code = eur.has(c.code) ? c.code : c.name, r = code === 'USD' ? 1 : eur.get(code) / usd; if (!r) { missing.push(c.name); continue } const rate = +r.toFixed(6); await set('currency', c, user, { rate, rates: [{ date, rate }, ...(c.rates || []).filter(x => x.date !== date)] }, `Rate of ${date} from the European Central Bank`); done++ }
  return `${done} rates of ${date} saved.${missing.length ? ` Not published by the bank, unchanged: ${missing.join(', ')}.` : ''}`
}
async function fetchRates(d, _, user) {
  if (!/ECB|European Central Bank/i.test(d.service || '')) throw new Fail('Set the service to ECB to fetch the daily rates of the European Central Bank')
  let xml; try { const r = await fetch('https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml', { signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error(r.status); xml = await r.text() } catch { throw new Fail('The rate service did not answer. The rates are unchanged.', 502) }
  const result = await readRates(xml, user); await set('rateProvider', d, user, { lastRun: now(), lastResult: result }, result); return say(result)
}
const WAIT = { Daily: 1, Weekly: 7, Monthly: 30 }
chores.push(async () => { for (const d of await col('rateProvider').find({ active: true, service: /ECB|European Central Bank/i, frequency: { $in: Object.keys(WAIT) } }).toArray()) if (!d.lastRun || d.lastRun.slice(0, 10) <= addDays(today(), -WAIT[d.frequency])) await fetchRates(d, null, null).catch(e => { if (!e.status) throw e; return set('rateProvider', d, null, { lastRun: now(), lastResult: e.message }) }) })

// ---------- entries and bills that post themselves on their date ----------
export async function autoPost() {
  for (const [k, key] of [['journalEntry', 'postEntry'], ['bill', 'post']]) for (const d of await col(k).find({ state: 'Draft', autoPost: true, date: { $lte: today() } }).toArray()) try { await runAction(k, d._id, key, {}, null) } catch (e) { if (!e.status) throw e; await set(k, d, null, { autoPost: false }, `Not posted automatically: ${e.message}`) } // switched off, so it does not fail every minute
}
chores.push(autoPost)
// Saved report files with an end date.
chores.push(async () => { for (const d of await col('downloadReport').find({ expiresOn: { $gt: '', $lt: today() } }).toArray()) { await db.collection('files').deleteMany({ model: 'downloadReport', id: d._id }); await remove('downloadReport', d._id, null) } })

// Makes the sign-in for a person of this customer or vendor and gives the link to choose a password.
async function grantPortal(d, p, user) {
  if (user.role !== 'Administrator') throw new Fail('Only an administrator can give portal access', 403)
  const email = String(p.email || d.email || '').toLowerCase().trim(), role = p.role || (d.partyTypes?.includes('Vendor') && !d.partyTypes.includes('Customer') ? 'Vendor' : 'Customer'); if (!email) throw new Fail('Enter the email address of the person')
  let u = await col('user').findOne({ email }); if (u && (u.org?.id !== d._id || u.role !== role)) throw new Fail('Another user already has this email'); if (u && !u.active) throw new Fail('This user is switched off. Switch it on under Administration, Users first.')
  u ||= await create('user', { name: p.name || d.contactPerson || d.name, email, role, org: d._id, active: true, password: `${randomBytes(24).toString('base64url')}a1` }, user)
  await set('org', d, user, { [role === 'Vendor' ? 'vendorPortal' : 'customerPortal']: true }, `${role} portal access given to ${email}`); const r = await resetLink(u, {}, user); return { message: 'Portal access given', link: { ...r.link, title: `Portal access for ${u.name}` } }
}
export const EXTRA = {
  rateProvider: { fetchRates },
  payment, pdc, asset, target, quote, house: { ...boxes('house'), async syncMbl(d, _, user) { if (!d.master) throw new Fail('Attach this house to a master shipment first'); return sendMbl(await get('master', d.master.id), [d], user) } },
  master: { ...boxes('master'), adjustCharges, fetchHouses, async syncMbl(d, _, user) { const houses = await openHouses(d); if (!houses.length) throw new Fail('Attach house shipments first'); return sendMbl(d, houses, user) }, async clearPackages(d, _, user) { await set('master', d, user, { containers: [], packages: [] }, 'All packages deleted'); return say('All packages deleted') } },
  proforma: { adjustDoc: adjustDoc('proforma'), pdcPay: pdcPay('proforma'), addCharges: addCharges('proforma', 'revenue'), rejectInvoice: refuse('proforma', 'Cancel') },
  org: { grantPortal },
  bill: { async fetchInvoice(d, _, user) {
    const i = await get('proforma', d.invoice.id); if (i.state === 'Cancel') throw new Fail(`${i.display} is cancelled`); if (d.lines?.length) throw new Fail('This bill already has lines. Delete them first.'); if (!i.lines?.length) throw new Fail(`${i.display} has no lines`)
    const job = d.house || d.master || d.job ? {} : { house: i.house, master: i.master, job: i.job, chargeFrom: i.house ? 'House' : i.master ? 'Master' : i.job ? 'Service Job' : d.chargeFrom }
    await set('bill', d, user, { ...job, currency: i.currency, lines: i.lines.map(({ charge, description, exRate, analytic, qty, price, tax }) => ({ charge, description, exRate, analytic, qty, price, tax })) }, `Lines taken from ${i.invoiceNo || i.ref}`); return say(`${i.lines.length} line${i.lines.length > 1 ? 's' : ''} taken from ${i.invoiceNo || i.ref}`)
  }, adjustDoc: adjustDoc('bill'), pdcPay: pdcPay('bill'), addCharges: addCharges('bill', 'cost'), rejectDraft: refuse('bill', 'Cancelled'), async sendBill(d, _, user) { if (!d.lines?.length) throw new Fail('Add at least one line first'); const note = `Sent to ${d.vendor?.name} (email simulated)`; if (d.state === 'Draft') await set('bill', d, user, { state: 'Sent' }, note); else await chat('bill', d._id, user, 'log', note); return say('Sent to the vendor (email simulated)') } },
  sellTariff: tariff('sellTariff', 'sell'), buyTariff: tariff('buyTariff', 'buy'),
}
