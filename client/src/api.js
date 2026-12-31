import { useEffect, useState } from 'react'
import { MODELS, REPORT_LABELS, listLabel } from '../../shared/schema.js'

export async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  let res
  try { res = await fetch('/api/' + path, { method, ...(body === undefined ? {} : body instanceof Blob ? { body, headers: { 'Content-Type': 'application/octet-stream' } } : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }) }) } catch { throw new Error('Cannot reach the server. Check that it is running, then try again.') }
  const data = await res.json().catch(() => ({}))
  if (res.status === 401 && path !== 'login') dispatchEvent(new Event('signed-out'))
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.')
  return data
}
// Loads data, ignores answers that arrive after a newer request, and can be reloaded.
export function useLoad(fn, deps) {
  const [s, set] = useState({ loading: true }), [n, again] = useState(0)
  useEffect(() => { let on = true; set(o => ({ ...o, loading: true, error: null })); fn().then(data => on && set({ data, loading: false }), e => on && set({ error: e.message, loading: false })); return () => { on = false } }, [...deps, n])
  return { ...s, reload: () => again(x => x + 1) }
}

// The payment page of the provider sends the customer back to a plain address.
const back = /^\?(paid|invoice|request)=(\d+)$/.exec(location.search); if (back) history.replaceState(null, '', `/#/${back[1] === 'request' ? 'request' : 'invoice'}/${back[2]}${back[1] === 'paid' ? '?paid=1' : ''}`)
// ---------- hash router with an unsaved-changes guard ----------
let guard = null, current = location.hash
export const setGuard = fn => { guard = fn }
const parse = () => { const [path, qs = ''] = location.hash.replace(/^#\/?/, '').split('?'); return { path, parts: path.split('/').map(decodeURIComponent), query: Object.fromEntries(new URLSearchParams(qs)), key: location.hash } }
export const go = (path, replace) => { const h = '#/' + path; replace ? (history.replaceState(null, '', h), dispatchEvent(new HashChangeEvent('hashchange'))) : (location.hash = h) }
export function useRoute() {
  const [r, set] = useState(parse)
  useEffect(() => {
    const on = () => { if (location.hash === current) return set(parse()); if (guard && !confirm('Discard your unsaved changes?')) { history.replaceState(null, '', current || '#/'); return } guard = null; current = location.hash; set(parse()) }
    const leave = e => { if (guard) e.preventDefault() }
    addEventListener('hashchange', on); addEventListener('beforeunload', leave)
    return () => { removeEventListener('hashchange', on); removeEventListener('beforeunload', leave) }
  }, [])
  return r
}
export const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem('portlane.' + k)) ?? d } catch { return d } }, set: (k, v) => localStorage.setItem('portlane.' + k, JSON.stringify(v)) }

// The year chosen at sign-in: { id, name, from, to }.
export const chosenYear = () => store.get('year', null)

// ---------- screen language ----------
// The words come from the language record; a text without a translation stays English.
let words = {}
export function setLanguage(l) { words = l?.words || {}; document.documentElement.lang = l?.code || 'en'; document.documentElement.dir = l?.rtl ? 'rtl' : 'ltr' }
export const t = s => (typeof s === 'string' && Object.hasOwn(words, s) ? words[s] : s)

// ---------- formatting ----------
const nf = new Intl.NumberFormat('en', { maximumFractionDigits: 2 }), mf = new Intl.NumberFormat('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 }), cf = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
const df = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })
export const money = v => mf.format(+v || 0), number = v => nf.format(+v || 0), compact = v => cf.format(+v || 0)
let pattern = ''
export const setDateFormat = f => { pattern = /^(YYYY-MM-DD|DD\/MM\/YYYY|MM\/DD\/YYYY)$/.test(f) ? f : '' }
let zone
export const setTimeZone = z => { zone = z || undefined }
export const stamp = at => new Date(at).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: zone })
export const date = v => (!v ? '' : pattern ? pattern.replace('YYYY', v.slice(0, 4)).replace('MM', v.slice(5, 7)).replace('DD', v.slice(8, 10)) : df.format(new Date(v.slice(0, 10) + 'T00:00Z')))
export const today = () => new Date().toLocaleDateString('sv')
export const valueAt = (o, k) => k.split('.').reduce((x, p) => x?.[p], o)
export function show(f, v) {
  if (v === null || v === undefined || v === '') return ''
  switch (f?.type) {
    case 'money': return money(v); case 'num': return number(v); case 'date': return date(v); case 'dt': return `${date(v)} ${v.slice(11, 16)}`
    case 'bool': return v ? 'Yes' : 'No'; case 'rel': return v.name; case 'rels': return v.map(x => x.name).join(', '); case 'tags': return v.join(', '); case 'sel': case 'radio': return listLabel(f.opt, v); case 'password': return ''
    default: return String(v)
  }
}
export const isNum = f => ['num', 'money'].includes(f?.type)
export function download(name, content, type = 'text/csv;charset=utf-8') { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([content], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000) }
export const titleOf = parts => (parts[0] === 'm' ? MODELS[parts[1]]?.label : parts[0] === 'r' ? REPORT_LABELS[parts[1]] : { actions: 'Action Centre', shipment: 'Shipment Dashboard', quote: 'Quote Dashboard', onboarding: 'Onboarding Dashboard', booking: 'Carrier Booking Dashboard', target: 'Target vs Actual' }[parts[1]]) || ''
export const ranges = () => {
  const d0 = today(), y = +d0.slice(0, 4), m = +d0.slice(5, 7), iso = (Y, M, D) => new Date(Date.UTC(Y, M - 1, D)).toISOString().slice(0, 10), q = Math.floor((m - 1) / 3)
  const month = (label, k) => [label, iso(y, m - k, 1), iso(y, m - k + 1, 0)]
  return [month('This month', 0), month('Last month', 1), [`This quarter`, iso(y, q * 3 + 1, 1), iso(y, q * 3 + 4, 0)], ['Last quarter', iso(y, q * 3 - 2, 1), iso(y, q * 3 + 1, 0)], ['This year', `${y}-01-01`, `${y}-12-31`], ['Last year', `${y - 1}-01-01`, `${y - 1}-12-31`], ...(chosenYear() ? [[`Fiscal year ${chosenYear().name}`, chosenYear().from, chosenYear().to]] : [])]
}
