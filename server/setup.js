// What the accounting configuration does to documents: due dates from payment terms, taxes and accounts from fiscal
// positions, analytic accounts from the default rules, and a journal for each bank account of our own.
import { col } from './db.js'
import { addDays, create, hooks, link, num, prepare, setting, today } from './core.js'

const one = (k, ref) => (ref ? col(k).findOne({ _id: ref.id }) : null)
const dayIn = (date, months, day) => { const [y, m] = date.split('-').map(Number), end = new Date(Date.UTC(y, m + months, 0)).getUTCDate(); return new Date(Date.UTC(y, m - 1 + months, Math.min(Math.max(1, day), end))).toISOString().slice(0, 10) }
// The day on which the whole amount is due: the latest of the lines of the payment term.
export function dueOn(term, date) {
  const days = (term?.terms || []).map(l => {
    const n = num(l.days); if (l.options === 'of the following month') return dayIn(date, 1, n); if (l.options === 'of the current month') return dayIn(date, 0, n)
    const due = addDays(l.options === 'days after the end of the invoice month' ? dayIn(date, 0, 31) : date, n), fixed = num(l.dayOfTheMonth)
    return fixed ? (dayIn(due, 0, fixed) < due ? dayIn(due, 1, fixed) : dayIn(due, 0, fixed)) : due
  })
  return days.sort().at(-1) ?? null
}
export async function dueFor(org, k, date) {
  if (k === 'bill') return dueOn(await one('paymentTerm', org?.vendorTerms), date) ?? addDays(date, 30)
  return num(org?.creditDays) ? addDays(date, num(org.creditDays)) : dueOn(await one('paymentTerm', org?.paymentTerms), date) ?? addDays(date, num(await setting('defaultDueDays')) || 30)
}
// The fiscal position chosen on the partner, else the closest one that detects itself.
async function positionFor(org, company) {
  if (!org) return null
  if (org.fiscalPosition) return one('fiscalPosition', org.fiscalPosition)
  const all = await col('fiscalPosition').find({ auto: true, archived: { $ne: true } }).sort({ _id: 1 }).toArray(); if (!all.length) return null
  const groups = new Map((await col('countryGroup').find().toArray()).map(g => [g._id, g.countries || []])), zip = String(org.zip || '')
  const fit = all.filter(f => (!f.company || f.company.id === company?.id) && (!f.vatRequired || org.vat) && (!f.country || f.country.id === org.country?.id) && (!f.countryGroup || groups.get(f.countryGroup.id)?.includes(org.country?.name)) && (!f.states?.length || f.states.some(s => s.id === org.stateName?.id)) && (!(f.zipFrom && f.zipTo) || (zip && zip >= f.zipFrom && zip <= f.zipTo)))
  const rank = f => (f.zipFrom ? 16 : 0) + (f.states?.length ? 8 : 0) + (f.country ? 4 : 0) + (f.countryGroup ? 2 : 0) + (f.vatRequired ? 1 : 0); return fit.sort((a, b) => rank(b) - rank(a))[0] || null
}
// New invoice or bill lines with the taxes of the fiscal position and, where none is chosen, the analytic account of the best matching rule.
export async function dress(k, d, lines, user) {
  const who = d[k === 'bill' ? 'vendor' : 'customer'], day = d.date || today(), position = await one('fiscalPosition', d.fiscalPosition), rules = await col('analyticRule').find({ account: { $ne: null } }).sort({ _id: 1 }).toArray()
  const ASK = { partner: () => who?.id, user: () => (user?._id), company: () => d.company?.id, product: l => l.charge?.id }, asked = r => Object.keys(ASK).filter(f => r[f]).length
  return lines.map(l => {
    const swap = l.tax && position?.taxMap?.find(m => m.from?.id === l.tax.id), rule = !l.analytic && rules.filter(r => Object.entries(ASK).every(([f, v]) => !r[f] || r[f].id === v(l)) && (!r.from || r.from <= day) && (!r.to || r.to >= day)).sort((a, b) => asked(b) - asked(a))[0]
    return { ...l, ...(swap ? { tax: swap.to || null } : {}), ...(rule ? { analytic: rule.account, analyticTags: l.analyticTags?.length ? l.analyticTags : rule.tags || [] } : {}) }
  })
}
prepare.push(async (k, d, user) => {
  if (!['proforma', 'bill'].includes(k) || d.reversalOf || /Note$/.test(d.moveType)) return
  const org = await one('org', d[k === 'bill' ? 'vendor' : 'customer']); d.fiscalPosition ??= link(await positionFor(org, d.company))
  d.lines = await dress(k, d, d.lines || [], user); d.dueDate ||= await dueFor(org, k, d.date || today())
})
// Remembers who was invoiced and who billed us, for the filters on Organizations.
hooks.push(async (k, d, old) => { const who = !old && { proforma: d.customer, bill: d.vendor }[k]; if (who) await col('org').updateOne({ _id: who.id }, { $set: { [k === 'bill' ? 'hasBills' : 'hasInvoices']: true } }) })
// A bank account of our own gets a ledger account and a bank journal, so that payments can be booked on it.
hooks.push(async (k, d, old) => {
  if (k !== 'bankAccount' || old || !d.makeJournal) return
  const codes = await col('journal').distinct('code'); let n = 1; while (codes.includes(`BNK${n}`)) n++
  const account = await create('account', { name: d.name, accType: 'Bank' }, null, { internal: true })
  await create('journal', { code: `BNK${n}`, name: d.name, type: 'Bank', account: link(account), bankAccount: link(d), currency: d.currency, company: d.company, active: true }, null, { internal: true })
})
