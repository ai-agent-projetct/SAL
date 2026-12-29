// Forgotten passwords. Email is not sent from here, so an administrator gets the request and hands over a link that works once.
import { createHash, randomBytes } from 'node:crypto'
import { Fail, audit, create, num, today, update } from './core.js'
import { col, db } from './db.js'

const sha = t => createHash('sha256').update(t).digest('hex'), TITLE = 'Password reset requested', HOURS = 24, dead = () => new Fail('This link has expired or was already used. Ask for a new one.', 410)
// The sign-in page gets the same answer whether or not the email is known.
export async function askReset(email, ip) {
  const u = await col('user').findOne({ email: String(email || '').toLowerCase().trim(), active: true }); await audit(TITLE, u?.email || 'Unknown email', u?.name || 'Unknown', ip)
  if (!u || await col('activity').findOne({ name: TITLE, docModel: 'user', docId: u._id, state: 'Open' })) return
  for (const a of await col('user').find({ role: 'Administrator', active: true }).toArray()) await create('activity', { name: TITLE, type: 'To Do', dueDate: today(), assignedTo: a._id, notes: `${u.name} cannot sign in. Make sure the request is really from this person. Then open the user, choose Action, Create Password Reset Link, and pass the link on.`, docLabel: u.display, docModel: 'user', docId: u._id }, null, { internal: true, quiet: true })
}
export async function resetLink(d, _, user) {
  if (!d.active) throw new Fail('This user is not active'); const token = randomBytes(32).toString('base64url')
  await db.collection('resets').deleteMany({ user: d._id }); await db.collection('resets').insertOne({ _id: sha(token), user: d._id, expires: new Date(Date.now() + HOURS * 36e5) }); await audit('Password reset link created', d.email, user.name)
  for (const a of await col('activity').find({ name: TITLE, docModel: 'user', docId: d._id, state: 'Open' }).toArray()) await update('activity', a._id, { state: 'Done' }, user, { internal: true })
  return { message: 'Link created', link: { title: `Password reset for ${d.name}`, path: `/#/reset/${token}`, text: `Send this link to ${d.name} yourself, in a way you trust. It is shown only once, works once, and stops after ${HOURS} hours. Whoever has it can set the password.` } }
}
// A password that is too weak leaves the link usable. A saved one removes every link and session of the user (see userRules in core.js).
export async function usePassword(token, password, ip) {
  const r = await db.collection('resets').findOne({ _id: sha(String(token || '')), expires: { $gt: new Date() } }), u = r && await col('user').findOne({ _id: num(r.user), active: true }); if (!u) throw dead(); if (!password) throw new Fail('Enter a new password')
  await update('user', u._id, { password: String(password) }, null, { internal: true, note: 'Password reset with a link' }); await audit('Password reset with a link', u.email, u.name, ip)
}
