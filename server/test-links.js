// Checks of the outside connections against a stand-in server on this computer: node server/test-links.js
// It proves what Portlane sends and how it handles answers. It cannot prove that an authority accepts your data; use their test systems for that.
import assert from 'node:assert/strict'
import { constants, createCipheriv, createDecipheriv, createHash, createHmac, generateKeyPairSync, privateDecrypt, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { close, col, connect, db } from './db.js'
import { LISTS, PRIVATE, canWrite } from '../shared/schema.js'
import { addDays, create, get, today, update } from './core.js'
import { runAction } from './actions.js'
import { runSchedule, tick } from './jobs.js'
import { LINK, allowed, dcsaMilestones, keyStatus, major, minor, stripeSigned } from './links.js'
import { isImage, pdfScans, pixels, readScans } from './ocr.js'
import { canPay, confirmPayment, payDummy, startPayment, stripeHook } from './pay.js'
import { reportPdf } from './pdf.js'
import { indexes, seed } from './seed.js'

let n = 0
const ok = async (name, fn) => { try { await fn(); n++; console.log('ok  ', name) } catch (e) { process.exitCode = 1; console.log('FAIL', name, '\n    ', e.stack.split('\n').slice(0, 6).join('\n     ')) } }
const sha = b => createHash('sha256').update(b).digest('hex'), idOf = r => +r.open.split('/')[2]

// ---------- the stand-in for every outside system ----------
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 }), SEK = randomBytes(32), ecb = (make, key, b) => { const c = make('aes-256-ecb', key, null); return Buffer.concat([c.update(b), c.final()]) }
const seen = [], mode = {}, sessions = {}
const server = createServer(async (req, res) => {
  const parts = []; for await (const c of req) parts.push(c); const raw = Buffer.concat(parts).toString(), url = new URL(req.url, 'http://x'), p = url.pathname, json = () => JSON.parse(raw), form = () => Object.fromEntries(new URLSearchParams(raw)); seen.push({ p, q: Object.fromEntries(url.searchParams), h: req.headers, raw, method: req.method })
  const send = (o, status = 200, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(Buffer.isBuffer(o) ? o : JSON.stringify(o)) }
  if (p === '/moved') return send({}, 302, { Location: 'http://127.0.0.1:1/' })
  if (p === '/oauth' || p === '/connect/token' || p.endsWith('/openid-connect/token')) return form().client_secret === 'good' ? send({ access_token: 'T1', expires_in: 3600 }) : send({ error_description: 'Wrong secret' }, 401)
  if (p === '/eivital/v1.04/auth') { const x = JSON.parse(Buffer.from(privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(json().Data, 'base64')).toString(), 'base64')); return x.Password === 'good' ? send({ Status: 1, Data: { AuthToken: 'A1', Sek: ecb(createCipheriv, Buffer.from(x.AppKey, 'base64'), SEK).toString('base64') } }) : send({ Status: 0, ErrorDetails: [{ ErrorCode: '1', ErrorMessage: 'Invalid login' }] }) }
  if (p === '/eicore/v1.03/Invoice') { mode.in = JSON.parse(ecb(createDecipheriv, SEK, Buffer.from(json().Data, 'base64'))); return mode.reject ? send({ Status: 0, ErrorDetails: [{ ErrorCode: '3028', ErrorMessage: 'GSTIN is not active' }] }) : send({ Status: 1, Data: ecb(createCipheriv, SEK, Buffer.from(JSON.stringify({ Irn: 'f'.repeat(64), AckNo: 77, AckDt: '2026-12-29 10:00:00', SignedQRCode: 'signed.qr.code' }))).toString('base64') }) }
  if (p === '/api/v1.0/documentsubmissions/') { const d = json().documents[0]; mode.my = d; return mode.reject ? send({ acceptedDocuments: [], rejectedDocuments: [{ error: { message: 'TIN is not valid' } }] }, 202) : send({ submissionUid: 'S1', acceptedDocuments: [{ uuid: 'U1', invoiceCodeNumber: d.codeNumber }], rejectedDocuments: [] }, 202) }
  if (p === '/api/v1.0/documentsubmissions/S1') return send({ overallStatus: mode.valid ? 'valid' : 'in progress', documentSummary: [{ uuid: 'U1', longId: 'L1', status: mode.valid ? 'Valid' : 'Submitted' }] })
  if (p === '/provider') return mode.down ? send({ message: 'Try later' }, 503) : mode.hang ? req.socket.destroy() : send({ status: 'cleared', id: 9, reference: 'KSA-1', qr: 'AQx0' })
  if (p === '/logistics-objects') return send({}, 201, { Location: 'https://1r.example.com/logistics-objects/w1' })
  if (p === '/api/trakk/v0/integrations/fiata/fbl-json') return send(Buffer.from('%PDF-1.4 demo'), 200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="EFBL-55.pdf"' })
  if (p === '/v2/events') return req.headers['x-api-key'] === 'good' ? send(mode.events || [], mode.events ? 200 : 404) : send({ message: 'Unknown key' }, 401)
  if (p === '/v1/checkout/sessions') { const f = form(), s = { id: `cs_${Object.keys(sessions).length + 1}`, url: 'https://pay.example.com/x', status: 'open', payment_status: 'unpaid', amount_total: +f['line_items[0][price_data][unit_amount]'], currency: f['line_items[0][price_data][currency]'], back: f.success_url }; sessions[s.id] = s; return send(s) }
  const s = /^\/v1\/checkout\/sessions\/(\w+)(\/expire)?$/.exec(p); if (s) { if (s[2]) sessions[s[1]].status = 'expired'; return send(sessions[s[1]]) }
  send({ message: 'Unknown path' }, 404)
})
await new Promise(r => server.listen(0, '127.0.0.1', r)); const HERE = `http://127.0.0.1:${server.address().port}`
process.env.WEBHOOK_ALLOW_PRIVATE = '1'

await connect({ memory: true, name: 'links' }); await indexes(); console.log('seeded in', await seed('test-only-pass1', 0.4), 'ms')
const [admin, , , ops] = await col('user').find().sort({ _id: 1 }).toArray(), act = (k, d, key, p, u = admin) => runAction(k, d._id ?? d, key, p, u), IN = await col('country').findOne({ code: 'IN' }), one = (k, q) => col(k).findOne(q)
const link = (kind, code, extra) => create('connection', { name: code, kind, code, baseUrl: HERE, active: true, clientId: 'me', username: 'user', ...extra }, admin), key = (code, o) => Object.assign(process.env, Object.fromEntries(Object.entries(o).map(([k, v]) => [`LINK_${code}_${k}`, v]))), off = d => update('connection', d._id, { active: false }, admin)
const invoice = async (company, extra, currency = 'USD') => {
  const o = await create('org', { name: `Buyer ${randomBytes(3).toString('hex')}`, partyTypes: ['Customer'], address: '5 Hall Road 560001', city: 'Bengaluru', phone: '+91 80 5555', ...extra }, admin), h = await create('house', { customer: o._id, transportMode: 'SEA', company: company._id }, ops), charge = await one('chargeMaster', {}), gst = await one('tax', { name: 'GST 18%' })
  await update('chargeMaster', charge._id, { hsn: '996511' }, admin); await create('charge', { kind: 'revenue', house: h._id, partner: o._id, charge: charge._id, description: 'Ocean freight', units: 2, rate: 500, tax: gst._id }, ops); const id = idOf(await act('house', h, 'proforma', {})), d = await get('proforma', id)
  if (d.currency?.name !== currency) await update('proforma', id, { currency: (await one('currency', { name: currency }))._id }, admin); await act('proforma', id, 'approveInvoice'); await act('proforma', id, 'createInvoice'); return get('proforma', id)
}
const lastMessage = () => col('ediMessage').findOne({}, { sort: { _id: -1 } })

await ok('rules: amounts, signatures, private addresses, keys, access', async () => {
  assert.deepEqual([minor(12.34, 'USD'), minor(500, 'JPY'), minor(1.234, 'KWD'), major(1234, 'USD'), major(500, 'JPY')], [1234, 500, 1230, 12.34, 500]); process.env.LINK_S_WEBHOOK = 'whsec'
  const raw = Buffer.from('{"a":1}'), t = Math.floor(Date.now() / 1000), v1 = createHmac('sha256', 'whsec').update(`${t}.`).update(raw).digest('hex'), l = { code: 'S' }
  assert.ok(stripeSigned(l, `t=${t},v1=${'0'.repeat(64)},v1=${v1}`, raw)); assert.ok(!stripeSigned(l, `t=${t},v1=${v1}`, Buffer.from('{"a":2}'))); assert.ok(!stripeSigned(l, `t=${t - 400},v1=${createHmac('sha256', 'whsec').update(`${t - 400}.`).update(raw).digest('hex')}`, raw)); assert.ok(!stripeSigned(l, undefined, raw)); assert.ok(!stripeSigned(l, `t=${t},v1=`, raw))
  delete process.env.WEBHOOK_ALLOW_PRIVATE; for (const u of ['http://127.0.0.1/', 'http://[::1]/', 'http://169.254.169.254/x', 'http://192.168.1.1/', 'http://localhost/', 'ftp://example.com/']) assert.equal(await allowed(u), false, u); await assert.rejects(link(LINK.PROVIDER, 'PLAIN'), /https/); process.env.WEBHOOK_ALLOW_PRIVATE = '1'
  await assert.rejects(link(LINK.PROVIDER, 'bad code'), /short code/); await assert.rejects(link(LINK.TRACK, 'NOCARRIER'), /carrier/i); assert.ok(PRIVATE.includes('connection') && !canWrite('Finance', 'connection')); assert.deepEqual(LISTS.linkKind, Object.values(LINK)); assert.match(keyStatus({ kind: LINK.MY, code: 'NONE' }), /LINK_NONE_SECRET: missing/)
})

const india = await one('company', { code: 'PEI' }), ksa = await one('company', { code: 'PES' }), ka = await one('fedState', { name: 'Karnataka' })
await ok('India: login, encryption, invoice layout, rejection, sending again', async () => {
  const l = await link(LINK.IN, 'NIC', { company: india._id, publicKey: publicKey.export({ type: 'spki', format: 'pem' }), sellerCity: 'Navi Mumbai', sellerPostcode: '400703' }), d = await invoice(india, { vat: '29AAAAA0000A1Z5', country: IN._id, stateName: ka._id })
  await assert.rejects(act('proforma', d, 'eInvoice'), /LINK_NIC_/); assert.equal((await get('proforma', d._id)).eStatus ?? null, null); assert.equal(await col('ediMessage').countDocuments({ name: d.invoiceNo }), 0) // nothing sent, nothing kept
  key('NIC', { SECRET: 'good', PASSWORD: 'wrong' }); await act('proforma', d, 'eInvoice'); assert.equal((await get('proforma', d._id)).eStatus, 'Rejected'); assert.match((await lastMessage()).answer, /Invalid login/)
  key('NIC', { PASSWORD: 'good' }); mode.reject = true; assert.match((await act('proforma', d, 'eInvoice')).message, /GSTIN is not active/); mode.reject = false; const m = await lastMessage(); assert.equal(m.state, 'Rejected'); await act('ediMessage', m, 'resend')
  const x = await get('proforma', d._id); assert.deepEqual([x.eStatus, x.eRef, x.eCode], ['Accepted', 'f'.repeat(64), 'signed.qr.code']); await assert.rejects(act('proforma', d, 'eInvoice'), /not available/i); await assert.rejects(act('ediMessage', m, 'resend'), /Not available/)
  const b = mode.in; assert.deepEqual([b.DocDtls.No, b.SellerDtls.Pin, b.BuyerDtls.Pin, b.BuyerDtls.Stcd, b.ItemList[0].HsnCd, b.ItemList[0].IsServc, b.ItemList[0].GstRt], [d.invoiceNo, 400703, 560001, '29', '996511', 'Y', 18]); assert.equal(b.ValDtls.AssVal, 84100); assert.equal(b.ValDtls.IgstVal, 15138); assert.equal(b.ValDtls.TotInvVal, 99238); assert.equal(b.ValDtls.TotInvValFc, d.total); await off(l)
})
await ok('Malaysia: token, document hash, waiting, valid with a code link', async () => {
  const MY = await one('country', { code: 'MY' }) || await create('country', { name: 'Malaysia', code: 'MY' }, admin); if (!await one('currency', { name: 'MYR' })) await create('currency', { name: 'MYR', code: 'MYR', rate: 4.4 }, admin)
  const co = await create('company', { name: 'Portlane Malaysia', code: 'PEM', country: MY._id, vat: 'C1234567890', address: 'Port Road 1', phone: '+60 3 5555' }, admin), l = await link(LINK.MY, 'MYI', { company: co._id, sellerCity: 'Port Klang', sellerPostcode: '42000', sellerState: '10', sellerReg: '202001', sellerActivity: '52291', sellerPhone: '+60 3 5555' }); key('MYI', { SECRET: 'good' })
  const d = await invoice(co, { vat: 'C999', registrationNo: '2019', country: MY._id }); await act('proforma', d, 'eInvoice'); assert.equal((await get('proforma', d._id)).eStatus, 'Queued'); const body = Buffer.from(mode.my.document, 'base64').toString(); assert.equal(mode.my.documentHash, sha(body)); const i = JSON.parse(body).Invoice[0]
  assert.equal(i.InvoiceTypeCode[0]._, '01'); assert.equal(i.TaxExchangeRate[0].CalculationRate[0]._, 4.4); assert.equal(i.LegalMonetaryTotal[0].PayableAmount[0]._, d.total); assert.equal(seen.at(-1).h.authorization, 'Bearer T1'); const m = await lastMessage(); assert.match((await act('ediMessage', m, 'checkMessage')).message, /Still/); await assert.rejects(act('ediMessage', m, 'resend'), /Not available/)
  mode.valid = true; await tick(); const x = await get('proforma', d._id); assert.equal(x.eStatus, 'Accepted'); assert.match(x.eCode, /\/U1\/share\/L1$/); assert.equal((await get('ediMessage', m._id)).state, 'Accepted'); assert.equal(seen.filter(s => s.p === '/connect/token').length, 1); await off(l)
})
await ok('provider: cleared, down, answer lost, redirect refused', async () => {
  const l = await link(LINK.PROVIDER, 'PROV', { auth: 'Bearer key', baseUrl: `${HERE}/provider`, country: ksa.country.id }); key('PROV', { SECRET: 'k1' }); const a = await invoice(ksa), b = await invoice(ksa), c = await invoice(ksa)
  await act('proforma', a, 'eInvoice'); assert.deepEqual([(await get('proforma', a._id)).eStatus, (await get('proforma', a._id)).eCode], ['Accepted', 'AQx0']); const s = seen.at(-1); assert.equal(s.h.authorization, 'Bearer k1'); assert.equal(JSON.parse(s.raw).lines[0].taxRate, 18)
  mode.down = true; await act('proforma', b, 'eInvoice'); mode.down = false; assert.equal((await lastMessage()).state, 'Queued'); assert.match((await lastMessage()).answer, /may have arrived/); await act('ediMessage', await lastMessage(), 'resend'); assert.equal((await get('proforma', b._id)).eStatus, 'Accepted')
  mode.hang = true; await act('proforma', c, 'eInvoice'); mode.hang = false; assert.match((await lastMessage()).answer, /may have arrived/)
  await update('connection', l._id, { baseUrl: `${HERE}/moved` }, admin); const d = await invoice(ksa); await act('proforma', d, 'eInvoice'); assert.equal((await get('proforma', d._id)).eStatus, 'Rejected'); await off(l); await assert.rejects(act('ediMessage', await lastMessage(), 'resend'), /not active/)
})
await ok('air waybills and FIATA eBL reach their systems', async () => {
  const a = await link(LINK.AWB, 'ONE', { auth: 'OAuth 2.0', tokenUrl: `${HERE}/oauth` }), e = await link(LINK.EBL, 'FIA', { tokenUrl: HERE, memberId: 'F1', partnerId: 'P1' }); key('ONE', { SECRET: 'good' }); key('FIA', { SECRET: 'good', PASSWORD: 'x' }); const port = c => one('port', { code: c }), [dxb, lhr, jea, ham] = await Promise.all(['AEDXB', 'GBLHR', 'AEJEA', 'DEHAM'].map(port)), org = await one('org', { partyTypes: 'Customer' }), air = await one('carrier', { name: 'Skylark Cargo' })
  const m = await create('master', { transportMode: 'AIR', mbl: '176-12345675', shipper: org._id, consignee: org._id, airline: air._id, flightNo: 'SK1', etd: today(), originPort: dxb._id, destinationPort: lhr._id, packs: 4, grossWeight: 200, chargeable: 200 }, ops).catch(e2 => { throw new Error(`master: ${e2.message}`) }); await act('master', m, 'sendEawb'); let s = seen.at(-1), w = JSON.parse(s.raw)
  assert.match(s.h['content-type'], /ld\+json/); assert.deepEqual([w['@type'], w['cargo:waybillPrefix'], w['cargo:waybillNumber'], w['cargo:waybillType']['@id']], ['cargo:Waybill', '176', '12345675', 'cargo:MASTER']); assert.equal((await lastMessage()).remoteId, 'https://1r.example.com/logistics-objects/w1')
  const h = await create('house', { transportMode: 'AIR', customer: org._id, master: m._id, hawbNo: 'PL-88', shipper: org._id, shipperAddress: 'x', consignee: org._id, consigneeAddress: 'y', airline: air._id, flightNo: 'SK1', etd: today(), originPort: dxb._id, destinationPort: lhr._id, packs: 2, grossWeight: 90, chargeable: 90 }, ops); await act('house', h, 'sendEawb'); w = JSON.parse(seen.at(-1).raw); assert.equal(w['cargo:masterWaybill']['@id'], 'https://1r.example.com/logistics-objects/w1'); assert.equal(w['cargo:waybillNumber'], 'PL88')
  const vessel = await one('vessel', {}), b = await create('house', { transportMode: 'SEA', customer: org._id, hblNo: 'HBL9', shipper: org._id, consignee: org._id, originPort: jea._id, destinationPort: ham._id, vessel: vessel._id, packs: 3, grossWeight: 900 }, ops); await act('house', b, 'issueEbl'); s = seen.at(-1); const x = JSON.parse(s.raw); assert.equal(s.q.softwareProviderId, 'P1'); assert.equal(x.supply_chain_consignment.cto.id[0].value, 'F1'); assert.equal(x.supply_chain_consignment.loadingBaseportLocation.countryCode, 'AE')
  assert.equal((await lastMessage()).remoteId, 'EFBL-55'); assert.ok(await db.collection('files').findOne({ model: 'house', id: b._id, name: 'FIATA eBL HBL9.pdf' })); await off(a); await off(e)
})
await ok('tracking: right port, real dates, typed dates stay, no doubles', async () => {
  const ev = (code, cls, at, un, more) => ({ eventType: 'X', [/DEPA|ARRI/.test(code) ? 'transportEventTypeCode' : 'equipmentEventTypeCode']: code, eventClassifierCode: cls, eventDateTime: `${at}T08:00:00+04:00`, eventLocation: { UNLocationCode: un, locationName: un }, equipmentReference: 'MSKU1234565', ...more }), D = addDays(today(), -3), E = addDays(today(), 9)
  mode.events = [ev('DEPA', 'ACT', D, 'AEJEA'), ev('ARRI', 'ACT', today(), 'SGSIN'), ev('DEPA', 'EST', today(), 'SGSIN'), ev('ARRI', 'EST', E, 'DEHAM'), ev('LOAD', 'ACT', D, 'AEJEA'), ev('GTOT', 'ACT', D, 'AEJEA', { emptyIndicatorCode: 'EMPTY' })]; const r = Object.fromEntries(dcsaMilestones(mode.events, { from: 'AEJEA', to: 'DEHAM' }).map(x => [x.event, x]))
  assert.equal(r.Departed.adt, `${D}T08:00`); assert.deepEqual([r.Arrived.adt, r.Arrived.edt], [null, `${E}T08:00`]); assert.ok(!r['Gate out']) // the stop on the way is not the arrival
  const line = await one('carrier', { mode: 'SEA' }) || await create('carrier', { name: 'Test Line' }, admin), l = await link(LINK.TRACK, 'TRK', { baseUrl: `${HERE}/v2`, carrier: line._id, auth: 'API key in a header', headerName: 'X-API-Key' }), org = await one('org', { partyTypes: 'Customer' }), [jea, ham] = await Promise.all(['AEJEA', 'DEHAM'].map(code => one('port', { code }))); key('TRK', { SECRET: 'good' })
  const h = await create('house', { transportMode: 'SEA', customer: org._id, shippingLine: line._id, originPort: jea._id, destinationPort: ham._id, etd: D, eta: E, containers: [{ number: 'MSKU1234565' }] }, ops); await update('house', h._id, { milestones: [...(h.milestones || []).filter(m => m.event !== 'Loaded on vessel'), { event: 'Loaded on vessel', adt: `${D}T06:30` }] }, ops)
  await act('house', h, 'track'); await act('house', h, 'track'); const ms = (await get('house', h._id)).milestones, of = e => ms.filter(m => m.event === e); assert.equal(of('Departed').length, 1); assert.equal(of('Departed')[0].adt, `${D}T08:00`); assert.equal(of('Loaded on vessel')[0].adt, `${D}T06:30`); assert.equal(of('Arrived')[0].adt ?? null, null)
  key('TRK', { SECRET: 'bad' }); await assert.rejects(act('house', h, 'track'), /401/); assert.match((await get('connection', l._id)).lastStatus, /Unknown key/); await off(l)
})
await ok('online payment: once, by signature or on return, wrong amounts are not booked', async () => {
  const l = await link(LINK.PAY, 'STR', {}), pef = await one('company', { code: 'PEF' }); key('STR', { SECRET: 'sk_test_x', WEBHOOK: 'whsec' }); const d = await invoice(pef), r = await startPayment(d, 'a@example.com', 'http://localhost:4200'), again = await startPayment(d, 'a@example.com', 'http://localhost:4200'); assert.equal(r.url, again.url); assert.equal(Object.keys(sessions).length, 1); assert.equal(sessions.cs_1.amount_total, Math.round(d.due * 100)); assert.equal(sessions.cs_1.back, `http://localhost:4200/?paid=${d._id}`)
  assert.equal(await confirmPayment(d._id), false); const hook = (s, k = 'whsec') => { const raw = Buffer.from(JSON.stringify({ type: 'checkout.session.completed', data: { object: s } })), t = Math.floor(Date.now() / 1000); return stripeHook('STR', `t=${t},v1=${createHmac('sha256', k).update(`${t}.`).update(raw).digest('hex')}`, raw) }, paid = Object.assign(sessions.cs_1, { payment_status: 'paid', status: 'complete', payment_intent: 'pi_1' })
  await assert.rejects(hook(paid, 'other'), /signature/); assert.equal((await get('proforma', d._id)).due, d.due); await Promise.all([hook(paid), hook(paid), confirmPayment(d._id)]); await hook(paid); const x = await get('proforma', d._id); assert.deepEqual([x.due, x.payments.length], [0, 1]); assert.equal(await col('payment').countDocuments({ reference: 'pi_1' }), 1); await assert.rejects(startPayment(x, null, 'http://x'), /nothing to pay/)
  const e = await invoice(pef); key('STR', { SECRET: '' }); assert.equal(await canPay(e), false); key('STR', { SECRET: 'sk_test_x' }); assert.equal(await canPay(e), true); await startPayment(e, null, 'http://x'); await hook({ ...sessions.cs_2, payment_status: 'paid', amount_total: 1, payment_intent: 'pi_2' }); assert.equal((await get('proforma', e._id)).due, e.due); assert.ok(await db.collection('chatter').findOne({ model: 'proforma', id: e._id, text: /not booked/ })); await off(l); await assert.rejects(startPayment(e, null, 'http://x'), /not switched on/)
})
await ok('dummy payment: only when switched on, declined books nothing, a double click pays once', async () => {
  const d = await invoice(await one('company', { code: 'PEF' })), pay = b => payDummy(d, b), due = async () => (await get('proforma', d._id)).due; delete process.env.DUMMY_PAYMENT
  assert.equal(await canPay(d), false); await assert.rejects(pay({ method: 'Card' }), /not switched on/); process.env.DUMMY_PAYMENT = '1'; assert.equal(await canPay(d), 'dummy')
  await assert.rejects(pay({ method: 'Gold' }), /Choose/); await assert.rejects(pay({ method: 'Card', decline: true }), /declined/); assert.equal(await due(), d.due)
  const r = await Promise.allSettled([pay({ method: 'Card' }), pay({ method: 'Card' })]); assert.equal(r.filter(x => x.status === 'fulfilled').length, 1); await assert.rejects(pay({ method: 'Card' })); assert.equal(await due(), 0); assert.equal((await get('proforma', d._id)).payments.length, 1)
  assert.equal(await col('payment').countDocuments({ reference: { $regex: `^DUMMY-${d._id}-` } }), 1)
  const e = await invoice(await one('company', { code: 'PEF' })), l = await link(LINK.PAY, 'REAL', {}); assert.equal(await canPay(e), false); key('REAL', { SECRET: 'x', WEBHOOK: 'y' }); assert.equal(await canPay(e), true); await assert.rejects(payDummy(e, { method: 'Card' }), /not switched on/); await off(l); delete process.env.DUMMY_PAYMENT // a real provider always wins
})
await ok('SFTP: commands, host key, failure is shown and the file is kept', async () => {
  const l = await link(LINK.SFTP, 'SF', { host: '127.0.0.1', port: 2222, hostKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample', folder: 'in' }); await assert.rejects(act('connection', l, 'testLink'), /LINK_SF_KEYFILE/); key('SF', { KEYFILE: 'C:/none/id' })
  const s = await create('reportSchedule', { name: 'Upload', report: 'customerDueReport', frequency: 'Daily', format: 'CSV (Excel)', sftp: l._id }, admin); process.env.SFTP_BIN = process.execPath // node refuses the ssh arguments, which stands for a failed transfer
  const r = await runSchedule(s, admin); assert.match(r.sent, /Not uploaded/); assert.ok(await db.collection('files').findOne({ model: 'downloadReport', id: r._id })); delete process.env.SFTP_BIN; await assert.rejects(act('connection', { _id: l._id }, 'testLink'), /SF: |known|refused|onnection/)
  const other = await link(LINK.PAY, 'NOTSFTP', { active: false }); await assert.rejects(update('reportSchedule', s._id, { sftp: other._id }, admin), /not an SFTP/); await update('connection', l._id, { hostKey: 'nonsense' }, admin); await assert.rejects(act('connection', l, 'testLink'), /host key/)
})
await ok('scans: text from a picture and from a scanned PDF, on this computer', async () => {
  const jpg = readFileSync(new URL('./test-scan.jpg', import.meta.url)); assert.ok(isImage(jpg)); assert.ok(pixels(jpg) > 1e5 && pixels(jpg) < 5e6); const pdf = Buffer.concat([Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /XObject /Subtype /Image /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`), jpg, Buffer.from('\nendstream\nendobj\n')]), found = pdfScans(pdf); assert.equal(found.length, 1)
  const text = await readScans(found); assert.match(text, /FS-2291/); assert.match(text, /2,900\.00/); await assert.rejects(readScans([Buffer.concat([jpg.subarray(0, 200), randomBytes(300)])])); assert.equal(pdfScans(reportPdf({ title: 'T', from: 'a', to: 'b', cols: [{ key: 'x', label: 'N' }], rows: [] })).length, 0)
})

console.log(`${n} checks passed`); server.close(); await db.dropDatabase(); await close(); process.exit()
