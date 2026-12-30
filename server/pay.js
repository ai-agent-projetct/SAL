// Paying an invoice online, on the payment page of the provider. Card details never reach Portlane.
import { col, db } from './db.js'
import { Fail, chat, create, get, link, now, setting } from './core.js'
import { keep } from './features.js'
import { runAction } from './actions.js'
import { chores } from './jobs.js'
import { LINK, byCode, closeSession, keyStatus, linkFor, major, minor, paySession, readSession, stripeSigned } from './links.js'

const book = () => db.collection('onlinePayments'), SYSTEM = { name: 'Online payment' }, OPEN = ['open', 'saving']
const payable = d => d.booked && d.moveType === 'Pro Forma' && d.due > 0
const payLink = async d => { const l = await linkFor(LINK.PAY, { company: d.company }); return l && !/missing/.test(keyStatus(l)) ? l : null }
// The dummy payment moves no money but closes the invoice, so it works only with DUMMY_PAYMENT=1 and never next to a real provider.
export const canPay = async d => payable(d) && !d.authorised && await setting('portalPay') !== 'No' && (await payLink(d) ? true : process.env.DUMMY_PAYMENT === '1' && !await linkFor(LINK.PAY, { company: d.company }) && 'dummy')
// A saved method is only a note that this customer pays by dummy card or bank transfer. No card details exist.
export const canSave = async () => !!await col('paymentAcquirer').findOne({ active: true, saveMethods: true })
export const savedFor = org => col('savedMethod').find({ 'org.id': org }).sort({ _id: 1 }).toArray()
export async function payDummy(d, { method, decline, save, saved } = {}, who) {
  if (saved) { method = (await savedFor(d.customer.id)).find(x => x._id === Number(saved))?.method; if (!method) throw new Fail('This saved payment method was removed. Choose another one.') }
  const r = await bookDummy(d, { method, decline })
  if (save === true && await canSave() && !(await savedFor(d.customer.id)).some(x => x.method === method)) await create('savedMethod', { name: method === 'Card' ? 'Dummy card ending 0000' : 'Dummy bank transfer', org: d.customer, method, savedBy: who || null }, null, { internal: true })
  return r
}
async function bookDummy(d, { method, decline }) {
  if (!payable(d)) throw new Fail('There is nothing to pay on this invoice'); if (await canPay(d) !== 'dummy') throw new Fail('Dummy payment is not switched on')
  if (!['Card', 'Bank transfer'].includes(method)) throw new Fail('Choose how to pay'); if (decline) throw new Fail('The dummy payment was declined. Nothing was booked.')
  if (starting.has(d._id)) throw new Fail('This payment is already being booked', 409); starting.add(d._id)
  try {
    if (method === 'Card' && await col('paymentAcquirer').findOne({ manual: true, active: true })) { // reserve now, book when someone here presses Capture Payment
      await keep('proforma', d._id, { authorised: d.due, authorisedOn: now(), authorisedRef: `DUMMY-${d._id}-${Date.now().toString(36).toUpperCase()}` }, { name: 'Dummy payment' }, `${d.due} reserved on the dummy card`); return { message: 'Dummy payment reserved. We confirm it shortly. No money was moved.' }
    }
    await runAction('proforma', d._id, 'payment', { amount: d.due, date: now().slice(0, 10), method, reference: `DUMMY-${d._id}-${Date.now().toString(36).toUpperCase()}` }, { name: 'Dummy payment' }) } finally { starting.delete(d._id) }
  return { message: 'Dummy payment booked. No money was moved.' }
}
// A customer reads that paying is not possible now; the reason stays with the connection, for the office.
const ask = p => p.catch(e => { console.error('Online payment:', e.message); throw new Fail('The payment page is not available at the moment. Try again later, or pay by bank transfer.', 502) })
const linkOf = async p => { const l = await byCode(p.link); if (!l) throw new Fail(`The payment connection ${p.link} is not active`); return l }

const starting = new Set() // ponytail: per server process, so a double click opens one payment page
export async function startPayment(d, email, origin) {
  if (!payable(d)) throw new Fail('There is nothing to pay on this invoice'); const l = await payLink(d); if (!l) throw new Fail('Online payment is not switched on')
  if (starting.has(d._id)) throw new Fail('The payment page is already being opened', 409); starting.add(d._id)
  try {
    const currency = d.currency?.name; if (!/^[A-Z]{3}$/.test(currency || '')) throw new Fail('This invoice has no currency. Ask us to correct it.')
    for (const p of await book().find({ invoice: d._id, state: { $in: OPEN } }).toArray()) { // never two open payments for one invoice
      const s = await ask(check(p)); if (s.payment_status === 'paid') return { paid: true, message: 'This invoice was already paid online. Thank you.' }
      if (s.status === 'complete') throw new Fail('Your payment is being processed by the bank'); if (s.status !== 'open') continue
      if (p.minor === minor(d.due, currency) && p.currency === currency && s.url) return { url: s.url }; await ask(linkOf(p).then(x => closeSession(x, p._id))); await book().updateOne({ _id: p._id }, { $set: { state: 'closed' } })
    }
    const s = await ask(paySession(l, { id: d._id, name: `Invoice ${d.invoiceNo || d.ref}`, amount: d.due, currency, email, back: { paid: `${origin}/?paid=${d._id}`, cancel: `${origin}/?invoice=${d._id}` } }))
    if (!s?.id || !/^https?:\/\//.test(s.url || '')) throw new Fail('The payment page could not be opened. Try again later.', 502)
    await book().insertOne({ _id: s.id, invoice: d._id, link: l.code, minor: minor(d.due, currency), currency, state: 'open', at: Date.now(), checked: Date.now() }); return { url: s.url }
  } finally { starting.delete(d._id) }
}
// Books a paid session exactly once, however often the provider reports it.
export async function settle(s) {
  const old = Date.now() - 5 * 6e4, p = await book().findOneAndUpdate({ _id: s.id, $or: [{ state: 'open' }, { state: 'saving', savingAt: { $lt: old } }] }, { $set: { state: 'saving', savingAt: Date.now() } }); if (!p) return
  const amount = major(p.minor, p.currency), reference = String(s.payment_intent || s.id); let problem = ''
  if (s.amount_total !== p.minor || String(s.currency).toUpperCase() !== p.currency) problem = `the provider reports ${s.amount_total} ${s.currency} instead of ${p.minor} ${p.currency}`
  else if (!await col('payment').countDocuments({ reference })) try { await runAction('proforma', p.invoice, 'payment', { amount, date: now().slice(0, 10), method: 'Card', reference }, SYSTEM) } catch (e) { if (!e.status) throw e; problem = e.message }
  if (problem) await chat('proforma', p.invoice, SYSTEM, 'note', `Paid online (${amount} ${p.currency}, reference ${reference}) but not booked: ${problem}. Book or refund it by hand.`)
  await book().updateOne({ _id: s.id }, { $set: { state: problem ? 'problem' : 'paid', problem: problem || null } })
}
async function check(p) { const s = await readSession(await linkOf(p), p._id); await book().updateOne({ _id: p._id }, { $set: { checked: Date.now() } }); if (s.payment_status === 'paid') await settle(s); else if (s.status === 'expired') await book().updateOne({ _id: p._id }, { $set: { state: 'closed' } }); return s }
// The customer is back from the payment page. The provider is asked, the address alone proves nothing.
export async function confirmPayment(id) { for (const p of await book().find({ invoice: id, state: { $in: OPEN } }).toArray()) await ask(check(p)); return (await get('proforma', id)).due <= 0 }
chores.push(async () => { for (const p of await book().find({ state: { $in: OPEN }, checked: { $lt: Date.now() - 6e5 } }).limit(10).toArray()) await check(p).catch(e => { if (!e.status) console.error(e) }) }) // in case the message of the provider never arrives

export async function stripeHook(code, signature, raw) {
  const l = await byCode(String(code)); let good = false; try { good = l?.kind === LINK.PAY && stripeSigned(l, signature, raw) } catch { /* no signing key in .env */ } if (!good) throw new Fail('The signature is not valid', 400)
  const e = JSON.parse(raw), s = e.data?.object; if (/^checkout\.session\.(completed|async_payment_succeeded)$/.test(e.type) && s?.payment_status === 'paid' && (await book().findOne({ _id: s.id }))?.link === l.code) await settle(s)
}
