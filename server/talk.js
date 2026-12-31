// Conversations between colleagues: chats of two people, and channels that all staff can read and write.
import { PORTAL_ROLES } from '../shared/schema.js'
import { Fail } from './core.js'
import { col, db } from './db.js'

const talks = () => db.collection('talks'), lines = () => db.collection('talkLines')
const open = user => ({ $or: [{ kind: 'channel' }, { kind: 'chat', members: user._id }] })
const channel = name => talks().updateOne({ _id: 'c-' + name }, { $setOnInsert: { kind: 'channel', name, n: 0, at: null } }, { upsert: true })

export async function talksOf(user) {
  await channel('general')
  const list = await talks().find(open(user)).sort({ at: -1 }).limit(200).toArray(), other = t => t.members?.find(i => i !== user._id)
  const people = new Map((await col('user').find({ _id: { $in: list.map(other).filter(Boolean) } }, { projection: { name: 1 } }).toArray()).map(u => [u._id, u.name]))
  return list.map(t => ({ id: t._id, kind: t.kind, name: t.name || people.get(other(t)) || 'Former colleague', at: t.at, last: t.last, unread: t.n - (t.seen?.[user._id] || 0) }))
}
export async function startTalk({ user: id, channel: title }, user) {
  if (title !== undefined) { const name = String(title).toLowerCase().trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40); if (!name) throw new Fail('Give the channel a name'); await channel(name); return { id: 'c-' + name, name } }
  const u = Number.isInteger(id) && id !== user._id && await col('user').findOne({ _id: id, active: true, role: { $nin: PORTAL_ROLES } }); if (!u) throw new Fail('Choose a colleague')
  const members = [user._id, u._id].sort((a, b) => a - b), _id = `u-${members.join('-')}`
  await talks().updateOne({ _id }, { $setOnInsert: { kind: 'chat', members, n: 0, at: null } }, { upsert: true }); return { id: _id, name: u.name }
}
const mine = async (id, user) => { const t = await talks().findOne({ _id: String(id), ...open(user) }); if (!t) throw new Fail('That conversation was not found', 404); return t }
const seen = (t, user) => talks().updateOne({ _id: t._id }, { $max: { [`seen.${user._id}`]: t.n } })
export async function readTalk(id, user) {
  const t = await mine(id, user), got = await lines().find({ talk: t._id }).sort({ _id: -1 }).limit(200).toArray(); await seen(t, user)
  return got.reverse().map(l => ({ id: l._id, by: l.name, own: l.user === user._id, at: l.at, text: l.text }))
}
export async function sayIn(id, text, user) {
  const t = await mine(id, user), at = new Date().toISOString(); text = String(text || '').trim().slice(0, 5000); if (!text) throw new Fail('Write something first')
  await lines().insertOne({ talk: t._id, user: user._id, name: user.name, at, text })
  await seen(await talks().findOneAndUpdate({ _id: t._id }, { $inc: { n: 1 }, $set: { at, last: `${user.name}: ${text.slice(0, 90)}` } }, { returnDocument: 'after' }), user)
}
