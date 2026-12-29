// What the groups of a user allow and hide. Administrators, portal users and API keys have no groups.
import { MODELS, PORTAL_ROLES } from '../shared/schema.js'
import { col } from './db.js'
import { Fail, buildQuery } from './core.js'

// Adds to the user: rights and menus (all groups together), access (record type: read, write, create, delete) and rules (record type: one list of conditions for each group).
export async function applyGroups(user) {
  if (user.role === 'Administrator' || PORTAL_ROLES.includes(user.role)) return user
  const all = await col('group').find({}).toArray(), mine = new Map(), take = g => { if (g && !mine.has(g._id)) { mine.set(g._id, g); for (const i of g.inherits || []) take(all.find(x => x._id === i.id)) } }
  for (const g of all) if (g.users?.some(u => u.id === user._id)) take(g)
  const list = [...mine.values()], access = {}, rules = {}
  for (const g of list) {
    for (const r of g.access || []) if (r.model) { const a = access[r.model] ??= {}; for (const w of ['read', 'write', 'create', 'delete']) a[w] = !!(a[w] || r[w]) }
    for (const [k, rs] of Map.groupBy((g.rules || []).filter(r => r.model), r => r.model)) (rules[k] ??= []).push(rs.map(({ field, op, value }) => ({ field, op, value })))
  }
  return Object.assign(user, { rights: [...new Set([...(user.rights || []), ...list.flatMap(g => g.rights || [])])], menus: [...new Set(list.flatMap(g => g.menus || []))], access, rules })
}
export const limited = user => Object.keys(user.rules || {}).length > 0 || Object.values(user.access || {}).some(a => a.read === false)
// A record outside the rules answers like one that does not exist.
export async function guardRecord(user, k, id) {
  if (!Object.hasOwn(MODELS, k) || !Number.isInteger(+id)) return
  if (user.access?.[k]?.read === false) throw new Fail(`Your groups do not allow you to open ${MODELS[k].label}`, 403)
  if (user.rules?.[k] && !await col(k).countDocuments({ $and: [{ _id: +id }, buildQuery(MODELS[k], {}, user)] })) throw new Fail('This record does not exist or was deleted', 404)
}
