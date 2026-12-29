// Work that happens by itself: report files on a schedule and messages to other systems.
import { createHmac } from 'node:crypto'
import { Binary } from 'mongodb'
import { col, db } from './db.js'
import { reportRows, toCsv } from '../shared/csv.js'
import { toXlsx } from '../shared/xlsx.js'
import { Fail, addDays, chat, create, hooks, now, num, today } from './core.js'
import { LINK, allowed, sftpPut } from './links.js'
import { report } from './reports.js'
import { reportPdf } from './pdf.js'

const two = n => String(n).padStart(2, '0')
export function nextRun(d, from = now()) {
  const at = day => `${day}T${two(Math.min(23, Math.max(0, num(d.hour ?? 7))))}:00`, day = from.slice(0, 10)
  if (d.frequency === 'Weekly') { const wd = new Date(day + 'T00:00Z').getUTCDay(), monday = addDays(day, (8 - wd) % 7); return at(monday) > from ? at(monday) : at(addDays(monday, 7)) } // Mondays
  if (d.frequency === 'Monthly') { const first = `${day.slice(0, 7)}-01`; return at(first) > from ? at(first) : at(`${addDays(`${day.slice(0, 7)}-28`, 5).slice(0, 7)}-01`) }
  return at(day) > from ? at(day) : at(addDays(day, 1))
}
export async function saveReport(key, query, user, format) {
  const r = await report(key, query), [ext, data] = format === 'PDF' ? ['pdf', reportPdf(r)] : format === 'Excel' ? ['xlsx', Buffer.from(toXlsx(reportRows(r), r.title))] : ['csv', Buffer.from(toCsv(reportRows(r)))]; if (data.length > 10 * 2 ** 20) throw new Fail('That report is too large to keep. Pick a shorter period.')
  const d = await create('downloadReport', { name: r.title, period: r.asOf ? `As of ${r.to}` : `${r.from} to ${r.to}`, rows: r.rows.length, requestedBy: user && !user.api ? { id: user._id, name: user.name } : null }, user, { internal: true })
  await db.collection('files').insertOne({ model: 'downloadReport', id: d._id, name: `${r.title} ${r.to}.${ext}`.replace(/[\\/]/g, '-'), size: data.length, user: user?.name || 'System', at: new Date().toISOString(), data: new Binary(data) }); return d
}
export async function runSchedule(d, user = null) {
  const q = { from: addDays(today(), -(num(d.daysBack) || { Daily: 1, Weekly: 7, Monthly: 31 }[d.frequency])), to: today(), company: d.company?.id, partner: d.customer?.id, customer: d.customer?.id }
  const r = await saveReport(d.report, Object.fromEntries(Object.entries(q).filter(x => x[1])), user, d.format || 'PDF')
  await col('reportSchedule').updateOne({ _id: d._id }, { $set: { lastRun: now(), nextRun: nextRun(d) } })
  const sent = [`${(d.recipients || []).length || !d.sftp ? `Sent to ${(d.recipients || []).join(', ') || 'nobody yet'} (email simulated)` : ''}`]
  if (d.sftp) try { // the file is kept in Portlane even when the upload fails
    const l = await col('connection').findOne({ _id: d.sftp.id }); if (l?.kind !== LINK.SFTP || !l.active) throw new Fail(`${d.sftp.name} is not an active SFTP connection`)
    const f = await db.collection('files').findOne({ model: 'downloadReport', id: r._id }); await sftpPut(l, [{ name: f.name, data: Buffer.from(f.data.buffer) }]); sent.push(`Uploaded to ${l.name}`)
  } catch (e) { if (!e.status) console.error(e); sent.push(`Not uploaded: ${e.status ? e.message : 'the transfer failed'}`) }
  const text = sent.filter(Boolean).join('. '); await chat('reportSchedule', d._id, user, 'log', `${r.name} (${r.rows} rows). ${text}`); return { ...r, sent: text }
}
// Other parts of the server add work here; it runs every minute.
export const chores = []
let busy = false
export async function tick() {
  if (busy) return; busy = true; try { await runDue() } finally { busy = false } // an outside system may answer slowly
}
async function runDue() {
  for (const c of chores) await c().catch(console.error)
  for (const d of await col('reportSchedule').find({ active: true, nextRun: { $lte: now() } }).toArray()) try { await runSchedule(d) } catch (e) { await col('reportSchedule').updateOne({ _id: d._id }, { $set: { nextRun: nextRun(d) } }); await chat('reportSchedule', d._id, null, 'log', `Not sent: ${e.status ? e.message : 'the report failed'}`); if (!e.status) console.error(e) }
}
hooks.push(async (k, d, old) => { if (k === 'reportSchedule' && old !== d && (!old || old.frequency !== d.frequency || old.hour !== d.hour)) await col('reportSchedule').updateOne({ _id: d._id }, { $set: { nextRun: nextRun(d) } }) })

// ---------- webhooks ----------
export async function sendHook(hook, body) {
  const text = JSON.stringify(body); let status
  try { if (!await allowed(hook.url)) status = 'Refused: private address'; else { const r = await fetch(hook.url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { 'Content-Type': 'application/json', 'X-Portlane-Signature': hook.secret ? createHmac('sha256', hook.secret).update(text).digest('hex') : '' }, body: text }); status = `${r.status}` } } catch (e) { status = `Failed: ${e.name === 'TimeoutError' ? 'no answer in 8 seconds' : 'cannot connect'}` }
  await col('webhook').updateOne({ _id: hook._id }, { $set: { lastStatus: status, lastAt: now() } }); return { ok: /^2/.test(status), status }
}
// Started by the server only, so tests and the seed never call other systems.
export function startJobs() {
  hooks.push(async (k, d, old) => { if (old === d || !['org', 'opportunity', 'quote', 'house', 'master', 'job', 'proforma', 'bill', 'payment', 'trip'].includes(k)) return
    const events = !old ? ['Created'] : ['Updated', ...(old.state !== d.state ? ['Status changed'] : [])]
    for (const h of await col('webhook').find({ active: true, model: k, event: { $in: events } }).toArray()) sendHook(h, { event: h.event, model: k, id: d._id, reference: d.display, state: d.state, at: now() }).catch(console.error) }) // not awaited: a slow receiver must not slow down saving
  // ponytail: one timer in this process and no retry queue. Move to a job queue if several servers run.
  const t = setInterval(() => tick().catch(console.error), 6e4); t.unref(); return t
}
