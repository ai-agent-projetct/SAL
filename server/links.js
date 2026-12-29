// Connections to outside systems: tax authorities, carriers, FIATA, Stripe and SFTP. Each one is a Connection record
// (Administration, Connections). Its secrets are never stored in the database: they are read from .env as LINK_<CODE>_SECRET and so on.
// Without an active connection the caller keeps its simulated answer. With one, a failure is shown and never replaced by a simulated answer.
import { spawn } from 'node:child_process'
import { constants, createCipheriv, createDecipheriv, createHash, createHmac, createPublicKey, publicEncrypt, randomBytes, timingSafeEqual } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { col } from './db.js'
import { LINK } from '../shared/schema.js'
import { Fail, now, num, round } from './core.js'

const sha = b => createHash('sha256').update(b).digest('hex'), slash = p => p.replace(/\\/g, '/')
export { LINK }
// Addresses the authorities publish. Anything else must be typed into the connection.
const BASE = {
  [LINK.IN]: { Test: 'https://einv-apisandbox.nic.in' }, [LINK.MY]: { Test: 'https://preprod-api.myinvois.hasil.gov.my', Live: 'https://api.myinvois.hasil.gov.my' }, [LINK.PAY]: { Test: 'https://api.stripe.com', Live: 'https://api.stripe.com' },
  [LINK.EBL]: { Test: 'https://api.kapsule-eu-uat.eu.komgo-sit.net', Live: 'https://api.kapsule-eu.komgo.io' },
}
const EBL_AUTH = { Test: 'https://identity.eu.komgo-sit.net', Live: 'https://keycloak.kapsule-eu.komgo.io' }

// ---------- keys ----------
const env = (l, part) => process.env[`LINK_${l.code}_${part}`] || ''
const needs = l => ({ [LINK.IN]: ['SECRET', 'PASSWORD'], [LINK.MY]: ['SECRET'], [LINK.EBL]: ['SECRET', 'PASSWORD'], [LINK.PAY]: ['SECRET', 'WEBHOOK'], [LINK.SFTP]: ['KEYFILE'] })[l.kind] || (l.auth && l.auth !== 'None' ? ['SECRET'] : [])
export const keyStatus = l => needs(l).map(p => `LINK_${l.code}_${p}: ${env(l, p) ? 'set' : 'missing'}`).join('\n') || 'No key needed'
const secret = (l, part) => env(l, part) || (() => { throw new Fail(`Add LINK_${l.code}_${part} to the .env file on the server and restart it`) })()

// ---------- calls ----------
const inside = ip => /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(ip) || /^(::1?$|::ffff:|f[cd]|fe80)/i.test(ip)
const openLan = () => process.env.WEBHOOK_ALLOW_PRIVATE === '1'
// Private addresses are refused, so neither a webhook nor a connection can reach machines behind the firewall. WEBHOOK_ALLOW_PRIVATE=1 turns that off.
export const publicHost = async host => { if (openLan()) return true; const ips = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }); return ips.every(i => !inside(i.address)) }
export async function allowed(url) { const { hostname, protocol } = new URL(url); return /^https?:$/.test(protocol) && publicHost(hostname.replace(/^\[|\]$/g, '')) }
const LIMIT = 20 * 2 ** 20
// sends: this call creates something on the other side, so a lost answer must not be read as "not sent".
async function http(l, url, { method = 'GET', headers = {}, json, form, sends } = {}) {
  let r, buf
  if (!URL.canParse(url)) throw new Fail(`Enter the full address in the connection ${l.name}`)
  if (!url.startsWith('https:') && !openLan()) throw new Fail('A connection must use an https address')
  try { if (!await allowed(url)) throw new Fail('That address is inside a private network') } catch (e) { throw e.status ? e : new Fail(`${l.name}: the address ${new URL(url).hostname} was not found`) }
  try {
    r = await fetch(url, { method, redirect: 'manual', signal: AbortSignal.timeout(25000), headers: { Accept: 'application/json', ...(json ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: json ? JSON.stringify(json) : form ? new URLSearchParams(form) : undefined })
    const parts = []; let n = 0; for await (const c of r.body || []) { if ((n += c.length) > LIMIT) throw new Error('too large'); parts.push(c) } buf = Buffer.concat(parts)
  } catch (e) {
    const never = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(e.cause?.code); throw Object.assign(new Fail(`${l.name} ${never ? 'cannot be reached' : 'did not answer in full'}`, 502), { unsure: !!sends && !never })
  }
  let data = null; try { data = JSON.parse(buf.toString()) } catch { /* not JSON, the caller decides */ }
  return { ok: r.ok, status: r.status, headers: r.headers, data, buf, sends }
}
const MESSAGE = /^(message|error_description|detail|title|ErrorMessage|error|errorMessage|description)$/
// The first readable reasons in an error answer, whatever its layout.
export function reasons(x, out = []) { if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) { if (typeof v === 'string' && MESSAGE.test(k) && !out.includes(v)) out.push(v); else reasons(v, out) } return out.slice(0, 5) }
const refused = (l, r) => Object.assign(new Fail(`${l.name} answered ${r.status}: ${reasons(r.data).join('; ').slice(0, 500) || r.buf.toString().replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) || 'no reason given'}`, 502), { unsure: !!r.sends && r.status >= 500 })
const must = (l, r) => { if (!r.ok) throw refused(l, r); return r }

const base = l => { const b = (l.baseUrl || BASE[l.kind]?.[l.environment] || '').replace(/\/+$/, ''); if (!b) throw new Fail(`Enter the address (URL) in the connection ${l.name}`); return b }
const tokens = new Map() // ponytail: in memory, per server process
async function cached(l, make) { const key = `${l._id}:${l.rev}`, t = tokens.get(key); if (t?.until > Date.now()) return t.value; const { value, seconds } = await make(); tokens.set(key, { value, until: Date.now() + Math.max(0, seconds - 60) * 1000 }); return value }
const oauth = (l, url, form) => cached(l, async () => { const r = must(l, await http(l, url, { method: 'POST', form })); if (!r.data?.access_token) throw new Fail(`${l.name} gave no access token`, 502); return { value: r.data.access_token, seconds: num(r.data.expires_in) || 300 } })
// How a carrier, provider or ONE Record server wants to be signed in to.
async function auth(l) {
  const name = l.headerName || 'X-API-Key'
  switch (l.auth) {
    case 'API key in a header': return { [name]: secret(l, 'SECRET') }
    case 'Bearer key': return { Authorization: `Bearer ${secret(l, 'SECRET')}` }
    case 'User name and password': return { Authorization: `Basic ${Buffer.from(`${l.clientId || ''}:${secret(l, 'SECRET')}`).toString('base64')}` }
    case 'OAuth 2.0': return { Authorization: `Bearer ${await oauth(l, l.tokenUrl || '', { grant_type: 'client_credentials', client_id: l.clientId || '', client_secret: secret(l, 'SECRET'), ...(l.scope ? { scope: l.scope } : {}) })}`, ...(l.headerName ? { [l.headerName]: l.clientId || '' } : {}) }
    default: return {}
  }
}
// The connection to use: one for this company, carrier or country first, then a general one.
export async function linkFor(kind, { company, carrier, country } = {}) {
  const all = (await col('connection').find({ kind, active: true }).sort({ _id: 1 }).toArray()).filter(l => (!l.company || l.company.id === company?.id) && (kind === LINK.TRACK ? carrier && l.carrier?.id === carrier.id : !l.carrier || l.carrier.id === carrier?.id) && (kind !== LINK.PROVIDER || !l.country || l.country.id === country?.id))
  return all.sort((a, b) => !!b.company - !!a.company || !!b.country - !!a.country || !!b.carrier - !!a.carrier)[0] || null
}
export const byCode = code => (code ? col('connection').findOne({ code, active: true }) : null)
const mark = (l, status) => col('connection').updateOne({ _id: l._id }, { $set: { lastStatus: String(status).slice(0, 300), lastAt: now() } }) // no new rev, so tokens stay valid
async function noted(l, fn) { try { const r = await fn(); await mark(l, 'OK'); return r } catch (e) { tokens.delete(`${l._id}:${l.rev}`); await mark(l, e.status ? e.message : 'Failed'); throw e } } // sign in again next time

// ---------- e-invoice: India, NIC API, schema 1.1 ----------
const dmy = d => d.split('-').reverse().join('/'), cut = (s, n) => String(s ?? '').replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n)
const demand = (v, text) => { if (!v) throw new Fail(text); return v }
const pinOf = o => demand(/\b\d{6}\b/.exec(o.address || '')?.[0], `Add the 6-digit PIN code to the address of ${o.name}`)
// x: { d, co, org, lines, fx } with the lines already carrying their HSN code and tax rate; fx turns the invoice currency into rupees.
export function nicInvoice({ d, co, org, lines, fx = 1 }, l) {
  const abroad = d.gstTax === 'Zero-rated export', split = d.gstTax === 'CGST + SGST', items = lines.map((x, i) => {
    const ass = round(x.amount * fx), rt = abroad ? 0 : num(x.rate), tax = ass * rt / 100, half = round(tax / 2), igst = split ? 0 : round(tax), hsn = demand(x.hsn, `Enter the HSN or SAC code of ${x.name || x.description} first`)
    return { SlNo: String(i + 1), PrdDesc: cut(x.description, 300), IsServc: hsn.startsWith('99') ? 'Y' : 'N', HsnCd: hsn, Qty: x.qty, Unit: 'OTH', UnitPrice: Math.round(x.price * fx * 1000) / 1000, TotAmt: ass, Discount: 0, AssAmt: ass, GstRt: rt, IgstAmt: igst, CgstAmt: split ? half : 0, SgstAmt: split ? half : 0, TotItemVal: round(ass + igst + (split ? 2 * half : 0)) }
  }), sum = k => round(items.reduce((s, i) => s + i[k], 0)), state = g => String(g).slice(0, 2)
  return { Version: '1.1', TranDtls: { TaxSch: 'GST', SupTyp: abroad ? 'EXPWOP' : 'B2B', RegRev: 'N', IgstOnIntra: 'N' }, DocDtls: { Typ: d.moveType === 'Credit Note' ? 'CRN' : 'INV', No: demand(String(d.invoiceNo).length <= 16 && d.invoiceNo, `The invoice number ${d.invoiceNo} is longer than the 16 characters India allows`), Dt: dmy(d.invoicedOn) },
    SellerDtls: { Gstin: co.vat, LglNm: cut(co.name, 100), Addr1: cut(co.address, 100), Loc: cut(demand(l.sellerCity, 'Enter the seller city in the connection'), 50), Pin: +demand(l.sellerPostcode, 'Enter the seller PIN code in the connection'), Stcd: state(co.vat) },
    BuyerDtls: { Gstin: abroad ? 'URP' : org.vat, LglNm: cut(org.name, 100), Pos: abroad ? '96' : state(org.vat), Addr1: cut(demand(org.address, `Enter the address of ${org.name}`), 100), Loc: cut(demand(org.city, `Enter the city of ${org.name}`), 50), Pin: abroad ? 999999 : +pinOf(org), Stcd: abroad ? '96' : state(org.vat) },
    ItemList: items, ValDtls: { AssVal: sum('AssAmt'), CgstVal: sum('CgstAmt'), SgstVal: sum('SgstAmt'), IgstVal: sum('IgstAmt'), TotInvVal: sum('TotItemVal'), ...(fx === 1 ? {} : { TotInvValFc: d.total }) } }
}
const aes = (make, key, data) => { const c = make('aes-256-ecb', key, null); return Buffer.concat([c.update(data), c.final()]) }
export const seal = (key, text) => aes(createCipheriv, key, Buffer.from(text)).toString('base64'), unseal = (key, b64) => aes(createDecipheriv, key, Buffer.from(b64, 'base64'))
const rsaKey = pem => { try { return createPublicKey(/BEGIN/.test(pem) ? pem : `-----BEGIN PUBLIC KEY-----\n${String(pem || '').replace(/\s/g, '').match(/.{1,64}/g)?.join('\n')}\n-----END PUBLIC KEY-----`) } catch { throw new Fail('Paste the public key you got from the e-invoice portal into the connection') } }
const nicSay = (l, x) => { let e = x?.ErrorDetails; if (typeof e === 'string') try { e = JSON.parse(Buffer.from(e, 'base64')) } catch { e = { ErrorMessage: e } } return new Fail(`${l.name}: ${reasons({ e }).join('; ') || 'refused without a reason'}`, 502) }
const nicHead = (l, co) => ({ client_id: l.clientId || '', client_secret: secret(l, 'SECRET'), Gstin: co.vat })
const nicSession = (l, co) => cached(l, async () => {
  const app = randomBytes(32), login = Buffer.from(JSON.stringify({ UserName: l.username, Password: secret(l, 'PASSWORD'), AppKey: app.toString('base64'), ForceRefreshAccessToken: false })).toString('base64')
  const { data } = must(l, await http(l, `${base(l)}/eivital/v1.04/auth`, { method: 'POST', headers: nicHead(l, co), json: { Data: publicEncrypt({ key: rsaKey(l.publicKey), padding: constants.RSA_PKCS1_PADDING }, Buffer.from(login)).toString('base64') } }))
  if (String(data?.Status) !== '1') throw nicSay(l, data); return { value: { token: data.Data.AuthToken, sek: unseal(app, data.Data.Sek) }, seconds: 3000 } // the test system ends a session after 60 minutes
})
async function sendIN(l, x) {
  const body = nicInvoice(x, l), s = await nicSession(l, x.co)
  const { data } = must(l, await http(l, `${base(l)}/eicore/v1.03/Invoice`, { method: 'POST', sends: true, headers: { ...nicHead(l, x.co), user_name: l.username, AuthToken: s.token }, json: { Data: seal(s.sek, JSON.stringify(body)) } }))
  if (String(data?.Status) !== '1') throw nicSay(l, data); const a = JSON.parse(unseal(s.sek, data.Data)); return { state: 'Accepted', ref: a.Irn, code: a.SignedQRCode, answer: `Registered. IRN ${a.Irn}, acknowledgement ${a.AckNo} on ${a.AckDt}`, content: JSON.stringify(body, null, 2) }
}

// ---------- e-invoice: Malaysia, MyInvois, UBL 2.1 JSON, document version 1.0 ----------
const ISO3 = { AE: 'ARE', SA: 'SAU', IN: 'IND', SG: 'SGP', GB: 'GBR', DE: 'DEU', NL: 'NLD', US: 'USA', CN: 'CHN', AU: 'AUS', ES: 'ESP', QA: 'QAT', MY: 'MYS', PH: 'PHL', MX: 'MEX', BR: 'BRA', ID: 'IDN', TH: 'THA', VN: 'VNM', JP: 'JPN', KR: 'KOR', FR: 'FRA', IT: 'ITA' }
const v = (x, more) => [{ _: x, ...more }]
export function myInvoice({ d, co, org, lines, original, country, myr = 1 }, l, at = new Date()) {
  const cur = d.currency?.name || 'MYR', amt = n => v(round(n), { currencyID: cur }), stamp = at.toISOString(), note = d.moveType === 'Credit Note'
  const party = (name, tin, reg, a) => ({ PartyIdentification: [['TIN', tin], ['BRN', reg], ['SST', 'NA'], ['TTX', 'NA']].map(([schemeID, x]) => ({ ID: v(x, { schemeID }) })), PostalAddress: [{ CityName: v(a.city), PostalZone: v(a.zip || ''), CountrySubentityCode: v(a.state || '17'), AddressLine: [{ Line: v(cut(a.line, 150)) }], Country: [{ IdentificationCode: v(demand(ISO3[a.country], `The country of ${name} is not in the list for Malaysia yet`), { listID: 'ISO3166-1', listAgencyID: '6' }) }] }], PartyLegalEntity: [{ RegistrationName: v(cut(name, 300)) }], Contact: [{ Telephone: v(demand(a.phone, `Enter the phone number of ${name}`).replace(/[^+\d]/g, '')), ElectronicMail: v(a.email || '') }] })
  const tax = (base_, t, rate) => ({ TaxableAmount: amt(base_), TaxAmount: amt(t), ...(rate === undefined ? {} : { Percent: v(rate) }), TaxCategory: [{ ID: v(t ? '02' : '06'), TaxScheme: [{ ID: v('OTH', { schemeID: 'UN/ECE 5153', schemeAgencyID: '6' }) }] }] }), taxOf = x => round(x.amount * num(x.rate) / 100)
  const seller = party(co.name, co.vat, demand(l.sellerReg, 'Enter the seller registration number in the connection'), { city: demand(l.sellerCity, 'Enter the seller city in the connection'), zip: l.sellerPostcode, state: l.sellerState, line: co.address, country: 'MY', phone: l.sellerPhone || co.phone, email: co.email })
  const buyer = party(org.name, demand(org.vat || (country !== 'MY' && 'EI00000000020'), `Enter the tax number (TIN) of ${org.name}`), demand(org.registrationNo || (country !== 'MY' && 'NA'), `Enter the registration number of ${org.name}`), { city: demand(org.city, `Enter the city of ${org.name}`), zip: /\b\d{5}\b/.exec(org.address || '')?.[0], line: demand(org.address, `Enter the address of ${org.name}`), country, phone: org.phone || org.mobile, email: org.email })
  return { _D: 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2', _A: 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2', _B: 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2', Invoice: [{
    ID: v(d.invoiceNo), IssueDate: v(stamp.slice(0, 10)), IssueTime: v(`${stamp.slice(11, 19)}Z`), InvoiceTypeCode: v(note ? '02' : '01', { listVersionID: '1.0' }), DocumentCurrencyCode: v(cur), TaxCurrencyCode: v('MYR'),
    ...(cur === 'MYR' ? {} : { TaxExchangeRate: [{ SourceCurrencyCode: v(cur), TargetCurrencyCode: v('MYR'), CalculationRate: v(Math.round(myr * 1e5) / 1e5) }] }),
    ...(note ? { BillingReference: [{ InvoiceDocumentReference: [{ ID: v(demand(original?.invoiceNo, 'Set the invoice this credit note belongs to')), UUID: v(demand(original?.eRef, `Submit the e-invoice for ${original?.invoiceNo} first`)) }] }] } : {}),
    AccountingSupplierParty: [{ Party: [{ IndustryClassificationCode: v(demand(l.sellerActivity, 'Enter the seller business activity code (MSIC) in the connection'), { name: 'Freight forwarding' }), ...seller }] }], AccountingCustomerParty: [{ Party: [buyer] }],
    TaxTotal: [{ TaxAmount: amt(d.taxTotal), TaxSubtotal: [tax(d.untaxed, d.taxTotal)] }], LegalMonetaryTotal: [{ LineExtensionAmount: amt(d.untaxed), TaxExclusiveAmount: amt(d.untaxed), TaxInclusiveAmount: amt(d.total), PayableAmount: amt(d.total) }],
    InvoiceLine: lines.map((x, i) => ({ ID: v(String(i + 1)), InvoicedQuantity: v(x.qty, { unitCode: 'C62' }), LineExtensionAmount: amt(x.amount), TaxTotal: [{ TaxAmount: amt(taxOf(x)), TaxSubtotal: [tax(x.amount, taxOf(x), num(x.rate))] }], Item: [{ CommodityClassification: [{ ItemClassificationCode: v('022', { listID: 'CLASS' }) }], Description: v(cut(x.description, 300)) }], Price: [{ PriceAmount: amt(x.price) }], ItemPriceExtension: [{ Amount: amt(x.amount) }] })),
  }] }
}
const myHead = async l => ({ Authorization: `Bearer ${await oauth(l, `${base(l)}/connect/token`, { grant_type: 'client_credentials', client_id: l.clientId || '', client_secret: secret(l, 'SECRET'), scope: 'InvoicingAPI' })}` })
async function sendMY(l, x) {
  const body = JSON.stringify(myInvoice(x, l)), headers = await myHead(l)
  const { data } = must(l, await http(l, `${base(l)}/api/v1.0/documentsubmissions/`, { method: 'POST', sends: true, headers, json: { documents: [{ format: 'JSON', document: Buffer.from(body).toString('base64'), documentHash: sha(body), codeNumber: x.d.invoiceNo }] } }))
  const a = data?.acceptedDocuments?.[0]; if (!a) throw new Fail(`${l.name}: ${reasons(data?.rejectedDocuments).join('; ') || 'the document was not accepted'}`, 502)
  return { state: 'Queued', ref: a.uuid, code: null, remoteId: data.submissionUid || data.submissionUID, answer: `Received, document ${a.uuid}. The authority is still checking it.`, content: JSON.stringify(JSON.parse(body), null, 2) }
}
async function checkMY(l, m) {
  const { data } = must(l, await http(l, `${base(l)}/api/v1.0/documentsubmissions/${encodeURIComponent(m.remoteId)}?pageNo=1&pageSize=10`, { headers: await myHead(l) })), s = data?.documentSummary?.[0], state = String(s?.status || '').toLowerCase()
  if (state === 'valid') return { state: 'Accepted', ref: s.uuid, code: `${base(l).replace('//preprod-api.', '//preprod.').replace('//api.', '//')}/${s.uuid}/share/${s.longId}`, answer: `Valid, document ${s.uuid}` }
  return ['invalid', 'cancelled'].includes(state) ? { state: 'Rejected', answer: `${s.status}: ${reasons(s).join('; ') || 'open the document in the MyInvois portal for the reasons'}` } : null
}

// ---------- e-invoice through an accredited provider: Saudi Arabia, Philippines, Mexico, Brazil ----------
// Portlane sends one fixed JSON layout (see docs/SPEC.md); the provider, or a small adapter in front of it, signs it and clears it with the authority.
const verdict = (l, a) => { const s = String(a?.status || '').toLowerCase(), state = /^(accepted|cleared|reported|valid|approved)$/.test(s) ? 'Accepted' : /^(pending|queued|submitted|processing)$/.test(s) ? 'Queued' : 'Rejected'; return { state, ref: a?.reference || null, code: a?.qr || null, remoteId: a?.id ? String(a.id) : null, answer: state === 'Rejected' ? `${l.name}: ${reasons(a).join('; ') || s || 'no status in the answer'}` : `${a.status}${a.reference ? `, reference ${a.reference}` : ''}` } }
const sendProvider = async (l, x) => ({ ...verdict(l, must(l, await http(l, base(l), { method: 'POST', sends: true, headers: await auth(l), json: x.plain })).data), content: JSON.stringify(x.plain, null, 2) })
const checkProvider = async (l, m) => { const a = verdict(l, must(l, await http(l, `${base(l)}/${encodeURIComponent(m.remoteId)}`, { headers: await auth(l) })).data); return a.state === 'Queued' ? null : a }

// ---------- air waybill: IATA ONE Record ----------
const CARGO = 'https://onerecord.iata.org/ns/cargo#', CODES = 'https://onerecord.iata.org/ns/code-lists/'
export function waybill({ type, prefix, number, from, to, shipper, consignee, packs, weight, goods, codes = [], masterId }) {
  const c = (t, o) => ({ '@type': `cargo:${t}`, ...Object.fromEntries(Object.entries(o).filter(([, x]) => x !== null && x !== undefined && x !== '').map(([k, x]) => [`cargo:${k}`, x])) }), place = code => c('Location', { locationCodes: c('CodeListElement', { code }) }), party = (name, role) => c('Party', { partyDetails: c('Company', { name }), partyRole: { '@id': `${CODES}ParticipantIdentifier#${role}` } }), kg = c('Value', { numericalValue: { '@type': 'http://www.w3.org/2001/XMLSchema#double', '@value': String(weight) }, unit: { '@id': `${CODES}MeasurementUnitCode#KGM` } })
  return { '@context': { cargo: CARGO }, ...c('Waybill', { waybillType: { '@id': `cargo:${type}` }, waybillPrefix: prefix, waybillNumber: number, departureLocation: place(from), arrivalLocation: place(to), involvedParties: [party(shipper, 'SHP'), party(consignee, 'CNE')], masterWaybill: masterId ? { '@id': masterId } : null, shipment: c('Shipment', { goodsDescription: goods, totalGrossWeight: kg, specialHandlingCodes: codes.length ? codes.map(x => ({ '@id': `${CODES}SpecialHandlingCode#${x}` })) : null }), waybillLineItems: [c('WaybillLineItem', { pieceCountForRate: packs })] }) }
}
async function sendAwb(l, x) {
  const body = waybill(x), type = 'application/ld+json', r = must(l, await http(l, `${base(l)}/logistics-objects`, { method: 'POST', sends: true, headers: { ...await auth(l), 'Content-Type': type, Accept: type }, json: body })), at = r.headers.get('location')
  if (r.status !== 201 || !at) throw new Fail(`${l.name} answered ${r.status} without the address of the new waybill`, 502); return { state: 'Accepted', remoteId: at, answer: `Created as ${at}`, extra: JSON.stringify(body, null, 2) }
}

// ---------- FIATA eBL ----------
export function fbl({ d, agent, from, to, place }) {
  const t = value => ({ value: cut(value, 500) }), drop = o => Object.fromEntries(Object.entries(o).filter(([, x]) => x !== null && x !== undefined)), port = p => drop({ id: p.code, name: t(p.name), countryCode: p.country }), party = (n, a) => drop({ name: t(n), postalAddress: a ? { streetName: cut(a, 300) } : null }), box = (d.containers || []).filter(c => c.number)
  return { exchanged_document: { issueDateTime: { value: new Date().toISOString(), format: 'ISO 8601' }, originalIssuedQuantity: String(d.noOfOriginals || 3), documentStatus: { value: 'Original' }, issueLocation: { name: t(place) }, firstSignatoryAuthentication: { actualDateTime: { value: new Date().toISOString() }, statement: t(`For ${agent.name}`) }, additionalIdentifiers: [{ value: d.hblNo }] },
    supply_chain_consignment: { cto: { ...party(agent.name, agent.address), id: [{ value: agent.fiata, identificationSchemeAgency: 'FIATA' }] }, consignor: party(d.shipper.name, d.shipperAddress), consignee: party(d.consignee.name, d.consigneeAddress), loadingBaseportLocation: port(from), unloadingBaseportLocation: port(to), numberOfPackages: num(d.packs), mainCarriageTransportMovement: [drop({ name: t(d.vessel.name), voyageNumber: d.voyageNo ? { value: d.voyageNo } : null })],
      includedConsignmentItem: [drop({ grossWeight: { value: num(d.grossWeight), unit: 'KGM' }, grossVolume: num(d.volume) ? { value: num(d.volume), unit: 'MTQ' } : null, cargoNatureIdentification: { identificationText: [t(d.marks || 'Event equipment')] }, usedTransportEquipment: box.length ? box.map(c => drop({ id: { value: c.number }, affixedSeal: c.sealNumber ? [{ value: c.sealNumber }] : null })) : null })] } }
}
const eblHead = async l => ({ 'X-Alias-ID': l.clientId || '', Authorization: `Bearer ${await oauth(l, `${(l.tokenUrl || EBL_AUTH[l.environment]).replace(/\/+$/, '')}/auth/realms/fiata/protocol/openid-connect/token`, { grant_type: 'password', client_id: l.clientId || '', client_secret: secret(l, 'SECRET'), username: l.username || '', password: secret(l, 'PASSWORD') })}` })
async function sendEbl(l, x) {
  const body = fbl({ ...x, agent: { ...x.agent, fiata: demand(l.memberId, 'Enter your FIATA forwarder ID in the connection') } }), r = must(l, await http(l, `${base(l)}/api/trakk/v0/integrations/fiata/fbl-json?softwareProviderId=${encodeURIComponent(demand(l.partnerId, 'Enter the FIATA software provider ID in the connection'))}`, { method: 'POST', sends: true, headers: { ...await eblHead(l), Accept: 'application/pdf, application/json' }, json: body }))
  if (r.buf.subarray(0, 5).toString() !== '%PDF-') throw Object.assign(new Fail(`${l.name} answered without a PDF`, 502), { unsure: true })
  const id = /filename="?([^";]+?)(?:\.pdf)?"?(?:;|$)/i.exec(r.headers.get('content-disposition') || '')?.[1] || null; return { state: 'Accepted', remoteId: id, answer: `Registered with FIATA${id ? `, document ${id}` : ''}`, content: JSON.stringify(body, null, 2), file: { name: `FIATA eBL ${x.d.hblNo}.pdf`, data: r.buf } }
}

// ---------- sending ----------
const SEND = { [LINK.IN]: sendIN, [LINK.MY]: sendMY, [LINK.PROVIDER]: sendProvider, [LINK.AWB]: sendAwb, [LINK.EBL]: sendEbl }, CHECK = { [LINK.MY]: checkMY, [LINK.PROVIDER]: checkProvider }
// Gives an answer to store, or throws when nothing was sent because something is missing here. "unsure" means it may have arrived, so nobody should send it twice without looking.
export async function transmit(l, x) {
  try { return await noted(l, () => SEND[l.kind](l, x)) } catch (e) { if (e.status !== 502) throw e; return e.unsure ? { state: 'Queued', answer: `${e.message}. It may have arrived: check there before you send it again.` } : { state: 'Rejected', answer: e.message } }
}

export async function checkMessage(m) { const l = await byCode(m.sentThrough); return l && CHECK[l.kind] ? noted(l, () => CHECK[l.kind](l, m)) : null }

// ---------- carrier tracking: DCSA Track & Trace ----------
const EVENTS = { DEPA: 'Departed', ARRI: 'Arrived', LOAD: 'Loaded on vessel', DISC: 'Discharged', GTIN: 'Gate in', GTOT: 'Gate out', PICK: 'Cargo picked up', DROP: 'Delivered' }
// One milestone per event. A box can be loaded and unloaded several times on the way: the first counts at the origin, the last at the destination, unless the port matches exactly.
export function dcsaMilestones(events, { from, to } = {}) {
  const best = {}
  for (const e of events) {
    const code = e.transportEventTypeCode || e.equipmentEventTypeCode, event = EVENTS[code], at = String(e.eventDateTime || '').slice(0, 16); if (!event || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(at) || !/^(ACT|EST|PLN)$/.test(e.eventClassifierCode) || (e.emptyIndicatorCode === 'EMPTY' && /^GT/.test(code))) continue
    const loc = e.eventLocation || e.transportCall?.location || {}, un = e.transportCall?.UNLocationCode || loc.UNLocationCode || '', early = ['DEPA', 'LOAD', 'GTIN', 'PICK'].includes(code), exact = !!un && un === (early ? from : to), act = e.eventClassifierCode === 'ACT', rank = { ACT: 2, EST: 1, PLN: 0 }[e.eventClassifierCode]
    const b = best[event], n = { event, at, exact, rank, place: loc.locationName || e.transportCall?.location?.locationName || un, containerNumber: e.equipmentReference || null }
    if (!act) { if (!b?.plan || (exact && !b.plan.exact) || (exact === b.plan.exact && (rank > b.plan.rank || (rank === b.plan.rank && (early ? at < b.plan.at : at > b.plan.at))))) best[event] = { ...b, plan: n } } else if (!b?.done || (exact && !b.done.exact) || (exact === b.done.exact && (early ? at < b.done.at : at > b.done.at))) best[event] = { ...b, done: n }
  }
  return Object.entries(best).map(([event, { plan, done }]) => {
    if (done && plan?.exact && !done.exact) done = null // it left another port, not this one
    const x = done || plan; return { event, place: x.place, containerNumber: x.containerNumber, edt: plan?.at || null, adt: done?.at || null }
  }).sort((a, b) => (a.adt || a.edt).localeCompare(b.adt || b.edt))
}
// ref: { container, mbl, booking }; the first one that the carrier knows is used.
export const trackCarrier = (l, ref, ports) => noted(l, async () => {
  const tries = [['equipmentReference', ref.container], ['transportDocumentReference', ref.mbl], ['carrierBookingReference', ref.booking]].filter(t => t[1]); if (!tries.length) throw new Fail('Enter a container number, a master BL number or a carrier booking number first')
  const headers = await auth(l); let rows = []
  for (const [k, x] of tries) { const r = await http(l, `${base(l)}/events?${k}=${encodeURIComponent(x)}`, { headers }); if (r.status === 404) continue; const d = must(l, r).data, list = Array.isArray(d) ? d : d?.events || d?.data || []; rows = dcsaMilestones(Array.isArray(list) ? list : [], ports); if (rows.length) break }
  if (!rows.length) throw new Fail(`${l.name} has no events for this shipment yet`); return rows
})

// ---------- online payment: Stripe Checkout ----------
const ZERO = ['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'], THREE = ['BHD', 'JOD', 'KWD', 'OMR', 'TND'], factor = c => { const u = c.toUpperCase(); return ZERO.includes(u) ? 1 : THREE.includes(u) ? 1000 : 100 }
export const minor = (amount, currency) => { const n = Math.round(amount * factor(currency)); return THREE.includes(currency.toUpperCase()) ? Math.round(n / 10) * 10 : n }, major = (n, currency) => round(n / factor(currency))
const stripe = (l, path, o = {}) => http(l, `${base(l)}/v1/${path}`, { ...o, headers: { ...o.headers, Authorization: `Bearer ${secret(l, 'SECRET')}` } }).then(r => must(l, r).data)
export const paySession = (l, { id, name, amount, currency, email, back }) => noted(l, () => stripe(l, 'checkout/sessions', { method: 'POST', headers: { 'Idempotency-Key': randomBytes(16).toString('hex') }, form: {
  mode: 'payment', client_reference_id: String(id), 'metadata[invoice]': String(id), 'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': currency.toLowerCase(), 'line_items[0][price_data][unit_amount]': String(minor(amount, currency)), 'line_items[0][price_data][product_data][name]': name, ...(email ? { customer_email: email } : {}), success_url: back.paid, cancel_url: back.cancel } }))
export const closeSession = (l, id) => stripe(l, `checkout/sessions/${encodeURIComponent(id)}/expire`, { method: 'POST' })
export const readSession = (l, id) => stripe(l, `checkout/sessions/${encodeURIComponent(id)}`)
export function stripeSigned(l, header, raw, at = Date.now()) {
  const parts = String(header || '').split(',').map(p => p.split('=')), t = parts.find(p => p[0].trim() === 't')?.[1]; if (!t || Math.abs(at / 1000 - +t) > 300 || !Buffer.isBuffer(raw)) return false
  const want = createHmac('sha256', secret(l, 'WEBHOOK')).update(`${t}.`).update(raw).digest(); return parts.some(([k, s]) => { const got = k.trim() === 'v1' && /^[\da-f]{64}$/i.test(s) && Buffer.from(s, 'hex'); return got && timingSafeEqual(got, want) })
}

// ---------- SFTP, with the OpenSSH program that Windows, macOS and Linux already have ----------
const plainName = s => String(s).replace(/[^\w .()-]/g, '_').replace(/^[.\s-]+/, '').slice(0, 150) || 'file'
async function sftp(l, script, files = []) {
  const { host, port = 22, username, hostKey } = l; if (!/^[\w][\w.-]*$/.test(host || '') || !/^[\w][\w.@-]*$/.test(username || '')) throw new Fail('Enter the host name and user name of the SFTP server'); if (!Number.isInteger(+(port || 22))) throw new Fail('Enter a port number')
  if (!/^(ssh-|ecdsa-|sk-)[\w@.-]+ [A-Za-z0-9+/=]+/.test(hostKey || '')) throw new Fail('Paste the host key of the SFTP server, for example "ssh-ed25519 AAAA…", so nobody can pretend to be that server')
  if (!await publicHost(host).catch(() => { throw new Fail(`${host} was not found`) })) throw new Fail('That address is inside a private network'); const key = secret(l, 'KEYFILE'), dir = await mkdtemp(join(tmpdir(), 'portlane-'))
  try {
    const known = join(dir, 'known_hosts'), p = +(port || 22); await writeFile(known, `${p === 22 ? host : `[${host}]:${p}`} ${hostKey.trim().split(/\s+/).slice(0, 2).join(' ')}\n`)
    const puts = []; for (const [i, f] of files.entries()) { const local = join(dir, `f${i}`), n = plainName(f.name); await writeFile(local, f.data); puts.push(`put "${slash(local)}" "${n}.part"`, `-rm "${n}"`, `rename "${n}.part" "${n}"`) } // the final name appears only when the file is complete
    if (/["\r\n]/.test(l.folder || '')) throw new Fail('The folder name is not valid'); const input = [...(l.folder ? [`cd "${l.folder}"`] : []), ...puts, ...script, 'bye'].join('\n') + '\n'
    await new Promise((done, fail) => {
      const c = spawn(process.env.SFTP_BIN || 'sftp', ['-b', '-', '-P', String(p), '-i', key, '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile="${slash(known)}"`, '-o', 'ConnectTimeout=15', `${username}@${host}`], { windowsHide: true, timeout: 120000 }); let err = ''
      c.stderr.on('data', b => { err = (err + b).slice(-2000) }); c.stdout.resume(); c.stdin.on('error', () => {}); c.stdin.end(input)
      c.on('error', () => fail(new Fail('The sftp program was not found on the server'))); c.on('close', code => (code === 0 ? done() : fail(new Fail(`${l.name}: ${err.trim().split(/\r?\n/).filter(x => !/^(\*\*|Warning)|\.part|remove/i.test(x)).slice(-2).join(' ') || 'the transfer failed'}`, 502))))
    })
  } finally { await rm(dir, { recursive: true, force: true }) }
}
export const sftpPut = (l, files) => noted(l, () => sftp(l, [], files))

// ---------- the Test Connection button ----------
export const testLink = l => noted(l, async () => {
  if (l.kind === LINK.SFTP) return sftp(l, ['ls'])
  if (l.kind === LINK.PAY) { if (secret(l, 'SECRET').includes('_live_') !== (l.environment === 'Live')) throw new Fail(`The key in .env does not belong to the ${l.environment} environment`); return stripe(l, 'balance') }
  if (l.kind === LINK.MY) return myHead(l); if (l.kind === LINK.EBL) return http(l, `${base(l)}/api/trakk/v0/integrations/health`, { headers: await eblHead(l) }).then(r => must(l, r))
  if (l.kind === LINK.IN) return nicSession(l, demand(l.company && await col('company').findOne({ _id: l.company.id }), 'Choose the company this GST registration belongs to'))
  const r = await http(l, base(l), { headers: await auth(l) }); if ([401, 403].includes(r.status) || r.status >= 500) throw refused(l, r) // other answers show that the server is there and the sign-in was not refused
})

