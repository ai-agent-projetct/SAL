import express from 'express'
import { Binary, ObjectId } from 'mongodb'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { HIDDEN, LISTS, MASTER_LIST, MODELS, PORTAL_ROLES, PRIVATE, WRITE, can } from '../shared/schema.js'
import { close, col, connect, db } from './db.js'
import { Fail, addDays, audit, buildQuery, chat, clean, create, few, get, hash, link, model, now, num, remove, search, setting, today, update, verify } from './core.js'
import { chargeListAction, importRows, runAction } from './actions.js'
import { behind, dashboard, dropFavourite, saveFavourite } from './dash.js'
import { actionCentre, analyticBalance, entriesOf, flow, report, targets } from './reports.js'
import { applyGroups, guardRecord, limited } from './access.js'
import { closeTaxes, languageOf, printWord, wordReports } from './more.js'
import { saveReport, startJobs } from './jobs.js'
import { openApi } from './openapi.js'
import { askReset, usePassword } from './reset.js'
import { keyStatus } from './links.js'
import { isImage, pdfScans, readScans } from './ocr.js'
import { stripeHook } from './pay.js'
import { pdfText } from './pdf.js'
import { portal } from './portal.js'
import { demoPassword, indexes, seed } from './seed.js'
import { readTalk, sayIn, startTalk, talksOf } from './talk.js'
import { topUp } from './topup.js'

const app = express(), root = fileURLToPath(new URL('..', import.meta.url)), MB = 2 ** 20
const sha = t => createHash('sha256').update(t).digest('hex')
const DUMMY = hash('no such user')
app.disable('x-powered-by')
app.use((_, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' }); next() })
app.post('/api/stripe/:code', express.raw({ type: () => true, limit: '1mb' }), async (req, res) => { await stripeHook(req.params.code, req.headers['stripe-signature'], req.body); res.json({ received: true }) }) // signed by the provider, so it needs the untouched body and no sign-in
app.use('/api', express.json({ limit: '5mb', type: 'application/json' }))

// A number from Settings, kept between two limits so that a typing mistake cannot lock everybody out.
const amount = async (code, first, low, high) => { const v = await setting(code); return Math.min(high, Math.max(low, v === null || v === '' ? first : num(v))) }, sessionMs = async () => await amount('sessionDays', 7, 1, 90) * 864e5
const tokenOf = req => /(?:^|; )sid=([\w-]+)/.exec(req.headers.cookie || '')?.[1]
const cookie = { httpOnly: true, sameSite: 'strict', secure: process.env.SECURE_COOKIE === '1', path: '/' }
const tries = new Map() // ponytail: in memory, per server process
app.post('/api/login', async (req, res) => {
  const email = String(req.body?.email || '').toLowerCase().trim(), key = req.ip + email, t = tries.get(key)
  if (t && t.n >= await amount('loginTries', 8, 3, 50) && Date.now() - t.at < 15 * 6e4) throw new Fail('Too many attempts. Wait 15 minutes and try again.', 429)
  const user = await col('user').findOne({ email, active: true })
  if (!verify(req.body?.password ?? '', user?.pass || DUMMY) || !user) { if (tries.size > 5000) tries.clear(); tries.set(key, { n: (t?.n || 0) + 1, at: Date.now() }); await audit('Sign-in failed', email.slice(0, 100), user?.name || 'Unknown', req.ip); throw new Fail('Email or password is not correct', 401) }
  tries.delete(key); await audit('Signed in', user.email, user.name, req.ip); await col('user').updateOne({ _id: user._id }, { $set: { lastLogin: now() } })
  const token = randomBytes(32).toString('base64url'), life = await sessionMs()
  await db.collection('sessions').insertOne({ _id: sha(token), user: user._id, expires: new Date(Date.now() + life) })
  res.cookie('sid', token, { ...cookie, maxAge: life }).json({ ok: true })
})
const slow = key => { const t = tries.get(key), again = t && Date.now() - t.at < 15 * 6e4; if (again && t.n >= 10) throw new Fail('Too many attempts. Wait 15 minutes and try again.', 429); if (tries.size > 5000) tries.clear(); tries.set(key, { n: again ? t.n + 1 : 1, at: again ? t.at : Date.now() }) }
app.post('/api/forgot', (req, res) => { slow('reset ' + req.ip); askReset(req.body?.email, req.ip).catch(console.error); res.json({ ok: true }) }) // answers before it looks, so the time says nothing about the email
app.post('/api/reset', async (req, res) => { slow('reset ' + req.ip); await usePassword(req.body?.token, req.body?.password, req.ip); res.clearCookie('sid', cookie).json({ ok: true }) })
const expired = async u => { const days = num(await setting('passwordDays')); return days > 0 && !!u.passwordOn && u.passwordOn < addDays(today(), -days) }
app.use('/api', async (req, _res, next) => {
  const key = /^Bearer (plk_[\w-]+)$/.exec(req.headers.authorization || '')?.[1]
  if (key) { // another program with an API key: works like a user of the key's access group, but never sees users, keys or logs
    const k = await col('apiKey').findOne({ keyHash: sha(key), active: true }); if (!k) throw new Fail('This API key is not valid', 401)
    if (!/^\/(m|names|report|openapi\.json)(\/|$)/.test(req.path)) throw new Fail('Not available with an API key', 403)
    req.user = { _id: null, name: `API ${k.name}`, role: k.role, rights: [], api: true }; await col('apiKey').updateOne({ _id: k._id }, { $set: { lastUsed: now() } }); return next()
  }
  const t = tokenOf(req), s = t && await db.collection('sessions').findOne({ _id: sha(t), expires: { $gt: new Date() } })
  req.user = s && await col('user').findOne({ _id: s.user, active: true }, { projection: { pass: 0 } })
  if (!req.user) throw new Fail('Sign in to continue', 401)
  const open = /^\/(logout|me|password)$/.test(req.path); if (!open && await expired(req.user)) throw new Fail('Your password has expired. Choose a new one first.', 403)
  if (!open && PORTAL_ROLES.includes(req.user.role) !== /^\/portal\//.test(req.path)) throw new Fail('Not found', 404) // portal users see the portal only, staff everything else
  await applyGroups(req.user)
  next()
})
app.use(['/api/m/:k/:id', '/api/on/:k/:id', '/api/flow/:k/:id', '/api/word/:k/:id', '/api/entries/:k/:id'], async (req, _res, next) => { await guardRecord(req.user, req.params.k, req.params.id); next() })
app.use(['/api/report', '/api/dash'], (req, _res, next) => { if (limited(req.user)) throw new Fail('Your groups show you only a part of the records, so reports and dashboards are not available', 403); next() }) // their totals would show the rest
app.use('/api/portal', portal)
app.post('/api/password', async (req, res) => {
  const { old, password } = req.body || {}, u = await col('user').findOne({ _id: req.user._id }); if (!verify(old ?? '', u.pass)) throw new Fail('Your current password is not correct'); if (old === password || !password) throw new Fail('Choose a different password')
  await update('user', u._id, { password: String(password) }, null, { internal: true, note: 'Password changed' }); await audit('Password changed', u.email, u.name, req.ip)
  await db.collection('sessions').insertOne({ _id: sha(tokenOf(req)), user: u._id, expires: new Date(Date.now() + await sessionMs()) }); res.json({ ok: true }) // other devices are signed out
})
app.post('/api/logout', async (req, res) => { await db.collection('sessions').deleteOne({ _id: sha(tokenOf(req)) }); res.clearCookie('sid', cookie).json({ ok: true }) })
const lists = () => ({ lists: Object.fromEntries([...Object.values(MASTER_LIST), 'weightUnit', 'volumeUnit'].map(n => [n, LISTS[n]])), hidden: HIDDEN }) // changed under Freight Masters
app.get('/api/me', async (req, res) => {
  const mustChange = await expired(req.user); if (mustChange || PORTAL_ROLES.includes(req.user.role)) { const { _id, name, email, role, org } = req.user; return res.json({ user: { _id, name, email, role, org }, mustChange, portal: PORTAL_ROLES.includes(role), companies: [], activities: 0, messages: [], ...lists() }) }
  const [years, companies, activities, messages] = await Promise.all([col('fiscalYear').find({ from: { $ne: null }, to: { $ne: null } }, { projection: { name: 1, from: 1, to: 1 } }).sort({ from: -1 }).toArray(), col('company').find(req.user.only ? { _id: { $in: req.user.only } } : {}, { projection: { name: 1, code: 1, address: 1, street: 1, street2: 1, city: 1, zip: 1, email: 1, vat: 1, logo: 1, favicon: 1, bankDetails: 1 } }).toArray(), col('activity').find(buildQuery(MODELS.activity, { named: ['My Activities', 'Open'] }, req.user), { projection: { docModel: 1, dueDate: 1 } }).toArray(), req.user.notify === 'By email' ? [] : db.collection('chatter').find({ type: { $in: ['message', 'portal'] }, model: { $nin: [...(req.user.only ? Object.keys(MODELS) : []), ...Object.keys(req.user.rules || {}), ...Object.keys(req.user.access || {}).filter(k => req.user.access[k].read === false)] } }).sort({ at: -1 }).limit(20).toArray()])
  const settings = Object.fromEntries(await Promise.all(['dateFormat', 'pageSize', 'invoiceNote', 'invoicePayCode', 'uploadMb'].map(async c => [c, await setting(c)])))
  const todo = [...Map.groupBy(activities, a => a.docModel || null)].map(([model, l]) => { const late = l.filter(a => a.dueDate && a.dueDate < today()).length, now = l.filter(a => a.dueDate === today()).length; return { model, label: MODELS[model]?.label || 'Other', late, today: now, later: l.length - late - now } })
  res.json({ user: { ...req.user, outside: undefined, limited: limited(req.user) }, years, companies, activities: activities.length, todo, messages, settings, languages: (await col('language').find({ active: true }, { projection: { name: 1 } }).sort({ name: 1 }).toArray()).map(l => ({ id: l._id, name: l.name })), language: await languageOf(req.user), ...lists() })
})
app.post('/api/me/language', async (req, res) => { const l = req.body?.id ? await col('language').findOne({ _id: Number(req.body.id), active: true }) : null; if (req.body?.id && !l) throw new Fail('That language is not active'); await col('user').updateOne({ _id: req.user._id }, { $set: { language: link(l) } }); res.json({ ok: true }) })

// Only these: a new name would change the record rules that say "me", and the email is the sign-in.
app.post('/api/me/profile', async (req, res) => {
  const b = Object.fromEntries(['image', 'timezone', 'signature', 'notify', 'language'].filter(k => k in (req.body || {})).map(k => [k, req.body[k]])); if (b.language && !await col('language').findOne({ _id: Number(b.language.id), active: true })) throw new Fail('That language is not active')
  await update('user', req.user._id, b, req.user, { internal: true, note: 'Own preferences changed' }); res.json({ ok: true })
})
app.get('/api/talk', async (req, res) => res.json(await talksOf(req.user)))
app.post('/api/talk', async (req, res) => res.json(await startTalk(req.body || {}, req.user)))
app.get('/api/talk/:id', async (req, res) => res.json(await readTalk(req.params.id, req.user)))
app.post('/api/talk/:id', async (req, res) => { await sayIn(req.params.id, req.body?.text, req.user); res.json({ ok: true }) })

const readable = (req, k) => { model(k); if (!can(req.user, k, 'read')) throw new Fail(`Your groups do not allow you to open ${MODELS[k].label}`, 403); if (PRIVATE.includes(k) && !(k === 'auditLog' && !req.user.api && WRITE[req.user.role] && req.user.rights?.includes('Read audit log')) && (req.user.api || req.user.role !== 'Administrator')) throw new Fail(`Only administrators can open ${k === 'user' ? 'user accounts' : MODELS[k].label.toLowerCase()}`, 403) }
const writable = (req, k) => { readable(req, k); if (!can(req.user, k)) throw new Fail(`Your access group (${req.user.role}) can view ${MODELS[k].label} but not change it`, 403) }
const allowed = (req, k, what) => { if (!can(req.user, k, what)) throw new Fail(`Your access group (${req.user.role}) does not allow you to ${what} ${MODELS[k].label}`, 403) }, removable = (req, k) => { readable(req, k); allowed(req, k, 'delete') }
const creatable = (req, k) => { readable(req, k); allowed(req, k, 'create'); if (MODELS[k].noCreate) throw new Fail(`${MODELS[k].label} are created from other documents`, 409) }
const ids = b => { const a = (Array.isArray(b?.ids) ? b.ids : []).map(Number).filter(Number.isInteger); if (!a.length || a.length > 500) throw new Fail('Select between 1 and 500 records'); return a }
const each = async (list, fn) => { const errors = []; let done = 0; for (const id of list) try { await fn(id); done++ } catch (e) { if (!e.status) throw e; errors.push(e.message) } return { done, errors } }

app.get('/api/names/:k', async (req, res) => { if (['user', 'connection'].includes(req.params.k) && !req.user.api) model(req.params.k); else readable(req, req.params.k); const { rows } = await search(req.params.k, { q: String(req.query.q || ''), limit: 12, named: req.query.f ? [String(req.query.f)] : [] }, req.user); res.json(rows.map(link)) })
app.post('/api/m/:k/search', async (req, res) => { const { k } = req.params, opt = req.body || {}; readable(req, k); const b = opt.dash && await behind(opt.dash, k, req.user); res.json(await search(k, b ? { ...opt, named: [...(opt.named || []), ...b.named] } : opt, req.user, b?.extra)) })
app.post('/api/m/charge/list-action', async (req, res) => { writable(req, 'charge'); const { key, by, id, kind } = req.body || {}; await guardRecord(req.user, String(by), id); res.json(await chargeListAction(key, by, id, kind, req.user)) })
app.post('/api/m/:k/bulk', async (req, res) => {
  const { k } = req.params, m = model(k), { field, value } = req.body || {}, f = Object.hasOwn(m.fields, field) && m.fields[field]
  writable(req, k); if (!f || m.readonly.includes(field) || f.type === 'password') throw new Fail('That field cannot be updated in bulk')
  const list = ids(req.body), r = await each(list, async id => { await guardRecord(req.user, k, id); await update(k, id, clean(m, { [field]: value }), req.user, { note: 'Bulk update' }) })
  await create('bulkUpdate', { name: `${m.label}: ${f.label}`, model: m.label, field: f.label, value: String(value?.name ?? value ?? ''), count: r.done, records: (await col(k).find({ _id: { $in: list } }, { projection: { display: 1 } }).limit(200).toArray()).map(d => d.display).join(', '), source: 'Manual', user: link({ ...req.user, display: req.user.name }) }, req.user, { internal: true }); res.json(r)
})
app.post('/api/m/:k/delete', async (req, res) => { const { k } = req.params; removable(req, k); res.json(await each(ids(req.body), async id => { await guardRecord(req.user, k, id); await remove(k, id, req.user) })) })
app.post('/api/m/:k/import', async (req, res) => { creatable(req, req.params.k); const rows = req.body?.rows; if (!Array.isArray(rows) || !rows.length || rows.length > 5000) throw new Fail('Import between 1 and 5000 rows'); const r = await importRows(req.params.k, rows, req.user), m = MODELS[req.params.k]
  if (r.updated) await create('bulkUpdate', { name: `${m.label}: file import`, model: m.label, field: 'Several', source: 'Excel', fileName: String(req.body.file || '').slice(0, 200), newLines: r.created, records: r.records.slice(0, 200).join(', '), count: r.updated, user: link({ ...req.user, display: req.user.name }) }, req.user, { internal: true }); res.json(r) })
app.post('/api/m/:k', async (req, res) => { creatable(req, req.params.k); res.status(201).json(await create(req.params.k, req.body || {}, req.user)) })
app.get('/api/m/:k/:id', async (req, res) => {
  const { k, id } = req.params; readable(req, k)
  const { pass, data, keyHash, secret, ...doc } = await get(k, id); if (k === 'connection') doc.keys = keyStatus(doc); if (k === 'analyticAccount') doc.balance = await analyticBalance(doc._id)
  const smart = await Promise.all(MODELS[k].smart.filter(s => s.model).map(async s => {
    const where = { $and: [{ [s.by + '.id']: doc._id, ...s.where }, buildQuery(MODELS[s.model], {}, req.user)] }
    if (!s.sum) return { count: await col(s.model).countDocuments(where) }
    const [r] = await col(s.model).aggregate([{ $match: where }, { $group: { _id: null, sum: { $sum: '$' + s.sum }, count: { $sum: 1 } } }]).toArray(); return { count: r?.count || 0, sum: r?.sum || 0 }
  }))
  res.json({ doc, smart, writable: can(req.user, k), ...(MODELS[k].countFiles && { files: await db.collection('files').countDocuments({ model: k, id: doc._id }) }) })
})
app.put('/api/m/:k/:id', async (req, res) => { writable(req, req.params.k); await update(req.params.k, req.params.id, req.body || {}, req.user); res.json({ ok: true }) })
app.delete('/api/m/:k/:id', async (req, res) => { removable(req, req.params.k); await remove(req.params.k, req.params.id, req.user); res.json({ ok: true }) })
app.post('/api/m/:k/:id/copy', async (req, res) => { const { k, id } = req.params; creatable(req, k); const { _id, ref, password, email, ...d } = await get(k, id); if (PRIVATE.includes(k)) throw new Fail(`${MODELS[k].label} cannot be duplicated`); res.status(201).json(await create(k, { ...d, email, date: undefined, name: d.name ? `${d.name} (copy)` : undefined }, req.user)) })
app.post('/api/m/:k/:id/action/:key', async (req, res) => { writable(req, req.params.k); res.json(await runAction(req.params.k, req.params.id, req.params.key, req.body || {}, req.user)) })

// ---------- chatter, activities and files on a record ----------
const onRecord = async req => { readable(req, req.params.k); return get(req.params.k, req.params.id) }
app.get('/api/on/:k/:id', async (req, res) => {
  const d = await onRecord(req), at = { model: req.params.k, id: d._id }
  const [chatter, files, activities] = await Promise.all([db.collection('chatter').find(at).sort({ at: -1 }).limit(100).toArray(), db.collection('files').find(at, { projection: { data: 0 } }).toArray(), col('activity').find({ docModel: at.model, docId: at.id, state: 'Open' }).toArray()])
  res.json({ chatter, files, activities, followers: d.followers || [] })
})
// Tells the colleagues who chose email over the messages in the app.
const mailed = async (k, id, who, what, user) => { const to = await col('user').find({ ...who, notify: 'By email', active: true, _id: { $ne: user._id, ...who._id } }, { projection: { name: 1 } }).toArray(); if (to.length) await chat(k, id, user, 'log', `${what} emailed to ${to.map(u => u.name).join(', ')} (email simulated)${user.signature ? `\n${user.signature}` : ''}`) }
app.post('/api/on/:k/:id/post', async (req, res) => { const d = await onRecord(req), text = String(req.body?.text || '').trim().slice(0, 5000); if (!text) throw new Fail('Write something first'); await chat(req.params.k, d._id, req.user, ['note', 'portal'].includes(req.body.type) ? req.body.type : 'message', text); if (!['note', 'portal'].includes(req.body.type)) await mailed(req.params.k, d._id, { name: { $in: d.followers || [] } }, 'Message', req.user); res.json({ ok: true }) })
app.post('/api/on/:k/:id/activity', async (req, res) => { const d = await onRecord(req); const { name, type, dueDate, assignedTo, notes } = req.body || {}; const a = await create('activity', { name, type: type || 'To Do', dueDate, assignedTo, notes, docLabel: d.display, docModel: req.params.k, docId: d._id }, req.user, { internal: true }); if (req.body.done) await runAction('activity', a._id, 'done', {}, req.user); else if (a.assignedTo) await mailed(req.params.k, d._id, { _id: { $eq: a.assignedTo.id } }, `Activity “${a.name}”`, req.user); res.json({ ok: true }) })
app.post('/api/on/:k/:id/follow', async (req, res) => { const d = await onRecord(req), on = d.followers?.includes(req.user.name); await col(req.params.k).updateOne({ _id: d._id }, on ? { $pull: { followers: req.user.name } } : { $addToSet: { followers: req.user.name } }); res.json({ ok: true }) })
app.post('/api/on/:k/:id/files', express.raw({ type: () => true, limit: 10 * MB }), async (req, res) => {
  writable(req, req.params.k); const d = await onRecord(req), name = String(req.query.name || 'file').replace(/[\\/\r\n"]/g, '_').slice(0, 200)
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Fail('That file is empty'); const most = await amount('uploadMb', 10, 1, 10); if (req.body.length > most * MB) throw new Fail(`That file is too large. The limit is ${most} MB.`, 413)
  await db.collection('files').insertOne({ model: req.params.k, id: d._id, name, size: req.body.length, user: req.user.name, at: new Date().toISOString(), data: new Binary(req.body) })
  await chat(req.params.k, d._id, req.user, 'log', `Attached ${name}`); res.json({ ok: true })
})
const file = async req => { if (!ObjectId.isValid(req.params.f)) throw new Fail('File not found', 404); const f = await db.collection('files').findOne({ _id: new ObjectId(req.params.f) }); if (!f) throw new Fail('File not found', 404); await guardRecord(req.user, f.model, f.id); return f }
app.get('/api/files/:f', async (req, res) => { const f = await file(req); readable(req, f.model); res.attachment(f.name).type('application/octet-stream').send(Buffer.from(f.data.buffer)) })
app.delete('/api/files/:f', async (req, res) => { const f = await file(req); writable(req, f.model); await db.collection('files').deleteOne({ _id: f._id }); await chat(f.model, f.id, req.user, 'log', `Removed ${f.name}`); res.json({ ok: true }) })

app.post('/api/files/:f/public', async (req, res) => { const f = await file(req); writable(req, f.model); await db.collection('files').updateOne({ _id: f._id }, { $set: { public: !f.public } }); await chat(f.model, f.id, req.user, 'log', `${f.name} is ${f.public ? 'no longer' : 'now'} visible in the portal`); res.json({ ok: true }) })
// The text of an uploaded PDF, text file, photo or scan, for reading vendor invoices and packing lists.
app.post('/api/read-text', express.raw({ type: () => true, limit: 10 * MB }), async (req, res) => {
  const b = req.body; if (!Buffer.isBuffer(b) || !b.length) throw new Fail('That file is empty')
  let text = isImage(b) ? '' : pdfText(b); const scans = text.trim() ? [] : isImage(b) ? [b] : pdfScans(b); if (scans.length) text = await readScans(scans)
  if (!text.trim() || text.includes('\0')) throw new Fail('No text found in this file. Use a PDF, a text file, or a sharp JPG or PNG picture.'); res.json({ text: text.slice(0, 2e5), scanned: scans.length > 0 })
})
app.get('/api/flow/:k/:id', async (req, res) => { readable(req, req.params.k); res.json(await flow(req.params.k, req.params.id)) })
// Word files made from the templates under Docx Reports, and the accounting lines behind one document.
app.get('/api/word/:k/:id', async (req, res) => { readable(req, req.params.k); res.json(await wordReports(req.params.k, await get(req.params.k, req.params.id))) })
app.post('/api/word/:k/:id/:report', async (req, res) => { const { k, id, report } = req.params; readable(req, k); const { name, data } = await printWord(await get('docReport', report), k, await get(k, id), typeof req.body?.terms === 'string' ? req.body.terms.slice(0, 20000) : undefined); res.attachment(name).type('application/vnd.openxmlformats-officedocument.wordprocessingml.document').send(data) })
app.get('/api/entries/:k/:id', async (req, res) => { readable(req, req.params.k); res.json(await entriesOf(req.params.k, (await get(req.params.k, req.params.id))._id)) })
app.get('/api/actions', async (req, res) => res.json(await actionCentre(req.user, req.query.company)))
app.get('/api/openapi.json', (req, res) => res.json(openApi(`${req.protocol}://${req.get('host')}`)))

app.get('/api/report/:key', async (req, res) => res.json(await report(req.params.key, req.query)))
app.post('/api/report/taxReport/close', async (req, res) => { creatable(req, 'journalEntry'); res.json(await closeTaxes(req.body || {}, req.user)) })
// Keeps the report as a file under ETL, Download Report.
app.post('/api/report/:key/save', async (req, res) => { const { format, ...q } = req.body || {}, d = await saveReport(req.params.key, q, req.user, format); res.json({ open: `m/downloadReport/${d._id}`, message: 'Saved under ETL, Download Report' }) })
app.get('/api/dash/target', async (req, res) => res.json(await targets(few(req.query.company), /^\d{4}-\d\d$/.test(req.query.month) ? req.query.month : null)))
app.post('/api/dash/:name', async (req, res) => res.json(await dashboard(req.params.name, req.body || {}, req.user)))
app.post('/api/dash/:name/favourite', async (req, res) => res.json(await saveFavourite(req.params.name, req.body, req.user)))
app.delete('/api/dash/:name/favourite/:id', async (req, res) => res.json(await dropFavourite(req.params.name, req.params.id, req.user)))
app.use('/api', () => { throw new Fail('Not found', 404) })

await connect()
if (!await db.collection('meta').findOne({ _id: 'seed' }) && !await col('user').countDocuments({}, { limit: 1 })) { await indexes(); console.log('First start: loading demo data…'); await seed(demoPassword()); console.log('Demo data loaded. Sign in as admin@portlane.example.com; the password is DEMO_PASSWORD in .env') } else await indexes()
await topUp()
if (process.argv.includes('--dev')) { const { createServer } = await import('vite'); app.use((await createServer({ server: { middlewareMode: true } })).middlewares) }
else if (existsSync(root + 'dist')) app.use(express.static(root + 'dist'))
else app.get('/', (_, res) => res.status(503).send('Run "npm run build" first, or "npm run dev".'))
app.use((e, _req, res, _next) => { const status = e.status || 500; const known = e instanceof Fail; if (status >= 500 && !known) console.error(e); res.status(status).json({ error: status >= 500 && !known ? 'Something went wrong on the server. Try again.' : e.type === 'entity.too.large' ? 'That is too large. The limit is 10 MB per file.' : e.message }) })
const port = +process.env.PORT || 4200, server = app.listen(port, process.env.HOST || '127.0.0.1', e => { if (e) { console.error(e.message); process.exit(1) } console.log(`Portlane is ready on http://localhost:${port}`) })
startJobs()
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, async () => { server.close(); await close(); process.exit(0) })
