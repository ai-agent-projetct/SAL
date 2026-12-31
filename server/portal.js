// What customers and vendors see when they sign in. Every answer is built field by field, so costs, margins and internal notes never leave the office.
import express from 'express'
import { Binary, ObjectId } from 'mongodb'
import { col, db } from './db.js'
import { Fail, chat, create, get, now, num, remove, round, setting, today, update } from './core.js'
import { runAction } from './actions.js'
import { exposure } from './features.js'
import { canPay, canSave, confirmPayment, payDummy, savedFor, startPayment } from './pay.js'

export const portal = express.Router()
const take = (d, ...keys) => Object.fromEntries(keys.map(k => [k, d[k]?.name && d[k].id !== undefined ? d[k].name : d[k] ?? null]))
const only = role => (req, _res, next) => { if (req.user.role !== role) throw new Fail('Not found', 404); next() }
const mine = async (req, k, id, by) => { const d = await get(k, id); if (d[by]?.id !== req.org._id) throw new Fail('This record does not exist or was deleted', 404); return d } // the same answer as for a missing record
const list = (k, where, n = 200) => col(k).find(where).sort({ _id: -1 }).limit(n).toArray()
portal.use(async (req, _res, next) => {
  const o = req.user.org && await col('org').findOne({ _id: req.user.org.id }); if (!o || !o[req.user.role === 'Vendor' ? 'vendorPortal' : 'customerPortal']) throw new Fail('Portal access is switched off for your company. Ask your contact at Portlane.', 403)
  req.org = o; req.who = { ...req.user, name: `${req.user.name} (${o.name})` }; next()
})
const filesOf = (model, id) => db.collection('files').find({ model, id, public: true }, { projection: { name: 1, size: 1, at: 1, user: 1 } }).sort({ at: -1 }).toArray()
const store = async (req, model, id) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Fail('That file is empty'); const name = String(req.query.name || 'file').replace(/[\\/\r\n"]/g, '_').slice(0, 200)
  await db.collection('files').insertOne({ model, id, name, size: req.body.length, user: req.who.name, public: true, at: new Date().toISOString(), data: new Binary(req.body) }); await chat(model, id, req.who, 'log', `Attached ${name} in the portal`); return name
}
const raw = express.raw({ type: () => true, limit: 10 * 2 ** 20 })

// ---------- customers ----------
const cust = express.Router(); portal.use('/customer', only('Customer'), cust)
const SHOWN = { $in: ['Sent', 'Accepted', 'Expired'] } // quotes still being worked on, or turned down inside, stay inside
const quoteRow = q => ({ id: q._id, ...take(q, 'ref', 'state', 'date', 'expiryDate', 'transportMode', 'shipmentType', 'cargoType', 'originPort', 'destinationPort', 'currency'), total: q.totals?.revenue })
const jobRow = (k, d) => ({ id: d._id, k, ...take(d, 'ref', 'state', 'date', 'customerRef', 'transportMode', 'shipmentType', 'originPort', 'destinationPort', 'etd', 'eta', 'atd', 'ata', 'packs', 'grossWeight', 'volume', 'carbonEmission'), last: d.lastMilestone || null })
const invRow = d => ({ id: d._id, ...take(d, 'ref', 'moveType', 'invoiceNo', 'date', 'dueDate', 'currency', 'untaxed', 'taxTotal', 'total', 'paid', 'due', 'state'), job: (d.house || d.job || d.master)?.name || null })
const jobs = async o => (await Promise.all(['house', 'job'].map(async k => (await list(k, { 'customer.id': o._id })).map(d => jobRow(k, d))))).flat()
const invoices = async o => (await list('proforma', { 'customer.id': o._id, booked: true })).map(invRow)
cust.get('/home', async (req, res) => {
  const [q, j, i, e] = await Promise.all([list('quote', { 'customer.id': req.org._id, state: SHOWN }), jobs(req.org), invoices(req.org), exposure(req.org._id)])
  res.json({ quotes: q.map(quoteRow), jobs: j, invoices: i, account: { owed: e.owed, limit: num(req.org.creditLimit), days: num(req.org.creditDays) } })
})
const quote = async req => { const q = await mine(req, 'quote', req.params.id, 'customer'); if (!SHOWN.$in.includes(q.state)) throw new Fail('This record does not exist or was deleted', 404); return q }
cust.get('/quote/:id', async (req, res) => { const q = await quote(req); res.json({ ...quoteRow(q), ...take(q, 'incoterm', 'serviceMode', 'packs', 'grossWeight', 'volume'), modes: q.modeAmounts?.length > 1 ? q.modeAmounts.map(m => ({ mode: m.mode, total: m.revenue })) : [], charges: (q.charges || []).filter(c => c.include !== false).map(c => ({ name: c.description || c.charge?.name, basis: c.basis, units: c.units, price: c.sell, amount: round(num(c.units) * num(c.sell)) })) }) })
cust.post('/quote/:id/accept', async (req, res) => { const q = await quote(req), signedBy = String(req.body?.signedBy || '').trim().slice(0, 100); if (!signedBy) throw new Fail('Type your name to accept'); if (q.expiryDate && q.expiryDate < today()) throw new Fail('This quote has expired. Send an enquiry for a new price.'); await runAction('quote', q._id, 'accept', { signedBy, mode: req.body.mode ? String(req.body.mode) : null }, req.who); res.json({ message: 'Quote accepted. We will confirm the booking.' }) })
cust.post('/quote/:id/reject', async (req, res) => { const q = await quote(req); if (!['Sent'].includes(q.state)) throw new Fail(`Not possible while the status is ${q.state}`, 409); const reason = String(req.body?.reason || '').trim().slice(0, 500); if (!reason) throw new Fail('Tell us why, so we can improve the offer'); await update('quote', q._id, { state: 'Rejected', rejectReason: reason }, req.who, { internal: true, note: `Rejected by the customer: ${reason}` }); res.json({ message: 'Thank you. Your contact will read this.' }) })
cust.get('/ports', async (_req, res) => res.json((await list('port', {}, 1000)).map(p => ({ id: p._id, name: p.display || p.name, air: !!p.isAir })).sort((a, b) => a.name.localeCompare(b.name))))
cust.post('/enquiry', async (req, res) => {
  if (await setting('portalEnquiry') === 'No') throw new Fail('Enquiries are switched off. Please contact us.', 403)
  const b = req.body || {}, o = req.org, port = id => (id ? { id: +id } : null); if (!b.originPort || !b.destinationPort || !String(b.cargoDescription || '').trim()) throw new Fail('Choose both ports and describe the cargo'); if (b.shipDate && b.shipDate < today()) throw new Fail('Choose a shipping date from today on')
  const d = await create('opportunity', { customer: { id: o._id }, customerAddress: o.address, email: req.user.email, contactPerson: req.user.name, salesAgent: o.salesAgent, transportMode: b.transportMode || 'SEA', shipmentType: b.shipmentType || 'EXP', originPort: port(b.originPort), destinationPort: port(b.destinationPort), shipDate: b.shipDate || null, cargoDescription: String(b.cargoDescription).slice(0, 2000), date: today() }, req.who, { internal: true })
  await chat('opportunity', d._id, req.who, 'log', 'Enquiry from the customer portal'); res.json({ message: `Enquiry ${d.ref} sent. We will answer with a quote.` })
})
const job = async req => { const { k } = req.params; if (!['house', 'job'].includes(k)) throw new Fail('Not found', 404); return mine(req, k, req.params.id, 'customer') }
cust.get('/job/:k/:id', async (req, res) => {
  const { k } = req.params, d = await job(req), [files, messages] = await Promise.all([filesOf(k, d._id), db.collection('chatter').find({ model: k, id: d._id, type: 'portal' }, { projection: { text: 1, user: 1, at: 1 } }).sort({ at: -1 }).limit(100).toArray()])
  res.json({ ...jobRow(k, d), ...take(d, 'hblNo', 'hawbNo', 'lrNo', 'vessel', 'voyageNo', 'flightNo', 'shippingLine', 'airline', 'incoterm', 'shipper', 'consignee', 'deliveryAddress'), containers: (d.containers || []).map(c => take(c, 'number', 'type', 'sealNumber', 'weight')), packages: (d.packages || []).map(c => take(c, 'type', 'count', 'weight', 'volume')), milestones: (d.milestones || []).filter(m => m.public).map(m => take(m, 'event', 'place', 'edt', 'adt')).sort((a, b) => String(a.adt || a.edt || '9').slice(0, 10).localeCompare(String(b.adt || b.edt || '9').slice(0, 10))), files, messages })
})
cust.post('/job/:k/:id/message', async (req, res) => { const d = await job(req), text = String(req.body?.text || '').trim().slice(0, 5000); if (!text) throw new Fail('Write something first'); await chat(req.params.k, d._id, req.who, 'portal', text); res.json({ message: 'Sent' }) })
cust.post('/job/:k/:id/file', raw, async (req, res) => { if (await setting('portalUpload') === 'No') throw new Fail('Uploading is switched off. Please send the document by email.', 403); const d = await job(req); await store(req, req.params.k, d._id); res.json({ message: 'Uploaded' }) })
const invoice = async req => { const d = await mine(req, 'proforma', req.params.id, 'customer'); if (!d.booked) throw new Fail('This record does not exist or was deleted', 404); return d }
cust.post('/invoice/:id/pay', async (req, res) => res.json(await startPayment(await invoice(req), req.user.email, process.env.PUBLIC_URL?.replace(/\/+$/, '') || `${req.protocol}://${req.get('host')}`)))
cust.post('/invoice/:id/dummy', async (req, res) => res.json(await payDummy(await invoice(req), req.body, req.user.name)))
cust.post('/method/:id/remove', async (req, res) => { const m = (await savedFor(req.org._id)).find(x => x._id === Number(req.params.id)); if (!m) throw new Fail('This record does not exist or was deleted', 404); await remove('savedMethod', m._id, null); res.json({ message: 'Payment method removed' }) })
cust.post('/invoice/:id/paid', async (req, res) => { const d = await invoice(req); res.json({ message: await confirmPayment(d._id) ? 'Payment received. Thank you.' : 'We have not received the payment yet. This page will show it as soon as it arrives.' }) })
cust.get('/invoice/:id', async (req, res) => { const d = await invoice(req), c = d.company && await get('company', d.company.id); const payOnline = await canPay(d); res.json({ ...invRow(d), payOnline, ...(payOnline === 'dummy' ? { canSave: await canSave(), saved: (await savedFor(d.customer.id)).map(x => ({ id: x._id, name: x.name })) } : {}), reserved: num(d.authorised) || 0, note: await setting('invoiceNote'), customer: d.customer.name, address: d.customerAddress, seller: c && take(c, 'name', 'address', 'email', 'vat'), lines: (d.lines || []).map(l => ({ ...take(l, 'qty', 'price', 'subtotal', 'ppcc'), name: l.description || l.charge?.name })), payments: (d.payments || []).map(p => take(p, 'date', 'amount', 'reference')), installments: (d.installments || []).map(p => take(p, 'dueDate', 'amount', 'paid', 'due')) }) })

// ---------- vendors ----------
const vend = express.Router(); portal.use('/vendor', only('Vendor'), vend)
const rateRow = r => ({ id: r._id, ...take(r, 'ref', 'state', 'date', 'dueDate', 'transportMode', 'shipmentType', 'cargoType', 'originPort', 'destinationPort', 'currency', 'total', 'reminders'), charges: (r.charges || []).map(c => ({ ...take(c, 'basis', 'units', 'buy', 'minAmount', 'amount', 'remarks'), name: c.description || c.charge?.name })) })
const reqRow = r => ({ id: r._id, ...take(r, 'ref', 'state', 'date', 'rejectReason'), job: (r.house || r.job)?.name || null, amount: round((r.charges || []).reduce((s, c) => s + num(c.amount), 0)), charges: (r.charges || []).map(c => ({ ...take(c, 'units', 'rate', 'amount'), name: c.description || c.charge?.name })), bills: (r.bills || []).map(b => take(b, 'number', 'billDate', 'total', 'state')) })
vend.get('/home', async (req, res) => {
  const [r, q, b] = await Promise.all([list('rateRequest', { 'agent.id': req.org._id, state: { $ne: 'Cancelled' } }), list('vendorBillRequest', { 'vendor.id': req.org._id }), list('bill', { 'vendor.id': req.org._id, booked: true })])
  res.json({ rates: r.map(rateRow), requests: q.map(reqRow), bills: b.map(d => ({ id: d._id, ...take(d, 'ref', 'moveType', 'reference', 'date', 'dueDate', 'total', 'paid', 'due', 'state'), job: (d.house || d.job || d.master)?.name || null })) })
})
vend.post('/rate/:id', async (req, res) => {
  const r = await mine(req, 'rateRequest', req.params.id, 'agent'); if (!['Draft', 'Renegotiate'].includes(r.state)) throw new Fail('This request is closed', 409); const given = Array.isArray(req.body?.charges) ? req.body.charges : []
  for (const c of given) if (c?.buy !== undefined && c.buy !== '' && !(Number(c.buy) >= 0)) throw new Fail('Enter rates of zero or more')
  await update('rateRequest', r._id, { charges: r.charges.map((c, i) => ({ ...c, buy: num(given[i]?.buy), remarks: String(given[i]?.remarks || '').slice(0, 500), receivedBy: 'Portal' })) }, req.who, { internal: true }); await runAction('rateRequest', r._id, 'submitRate', {}, req.who); res.json({ message: 'Rates sent' })
})
vend.post('/rate/:id/keep', async (req, res) => { const r = await mine(req, 'rateRequest', req.params.id, 'agent'); await runAction('rateRequest', r._id, 'rejectRate', { reason: String(req.body?.reason || '').slice(0, 500) }, req.who); res.json({ message: 'Your first rate stays as it is' }) })
vend.post('/request/:id/bill', raw, async (req, res) => {
  const r = await mine(req, 'vendorBillRequest', req.params.id, 'vendor'); if (!['Pending Vendor Bill Upload', 'Vendor Bill Rejected'].includes(r.state)) throw new Fail('A bill for this request is already waiting for approval', 409)
  const p = { billNumber: String(req.query.number || '').slice(0, 60), total: num(req.query.total), billDate: /^\d{4}-\d\d-\d\d$/.test(req.query.date) ? req.query.date : today() }; if (!p.billNumber || p.total <= 0) throw new Fail('Enter the bill number and total')
  const file = await store(req, 'vendorBillRequest', r._id); await runAction('vendorBillRequest', r._id, 'uploadBill', { ...p, file }, req.who); res.json({ message: 'Bill sent for approval' })
})

portal.get('/file/:f', async (req, res) => {
  const f = ObjectId.isValid(req.params.f) && await db.collection('files').findOne({ _id: new ObjectId(req.params.f), public: true }), by = f && (req.user.role === 'Vendor' ? { vendorBillRequest: 'vendor' } : { house: 'customer', job: 'customer' })[f.model]; if (!by) throw new Fail('File not found', 404)
  await mine(req, f.model, f.id, by); res.attachment(f.name).type('application/octet-stream').send(Buffer.from(f.data.buffer))
})
