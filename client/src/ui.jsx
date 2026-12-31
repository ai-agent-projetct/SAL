import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import qrcode from 'qrcode-generator'
import { LISTS, MODELS, can, choices, listEntries, visible } from '../../shared/schema.js'
import { plainCsv } from '../../shared/csv.js'
import { isOldExcel, isXlsx, openXlsx } from '../../shared/xlsx.js'
import { api, show, t as tr } from './api.js'

export const Ctx = createContext(null)
export const useApp = () => useContext(Ctx)

const P = {
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 100 6 3 3 0 000-6', refresh: 'M20 11a8 8 0 00-14-4L4 9M4 4v5h5M4 13a8 8 0 0014 4l2-2M20 20v-5h-5', cloud: 'M7 18a4.500 4.500 0 01-.5-9A6 6 0 0118 9.500 4 4 0 0118 18M12 11v9M9 17l3 3 3-3', pie: 'M11 4a8 8 0 109 9h-9zM15 3.500A7 7 0 0120.500 9H15z', ring: 'M12 3a9 9 0 100 18 9 9 0 000-18M12 8a4 4 0 100 8 4 4 0 000-8',
  dash: 'M4 13h6V4H4zM14 20h6v-9h-6zM4 20h6v-4H4zM14 4v4h6V4z', box: 'M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10', sales: 'M4 19V9M10 19V5M16 19v-7M21 19H3', org: 'M4 21V6l8-3 8 3v15M9 21v-5h6v5M8 9h.01M12 9h.01M16 9h.01M8 12.5h.01M12 12.5h.01M16 12.5h.01', cal: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4', cash: 'M3 6h18v12H3zM12 9.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5M6.5 12h.01M17.5 12h.01', etl: 'M12 3v11M8 10l4 4 4-4M4 17v4h16v-4', gear: 'M4 7h10M18 7h2M4 17h2M10 17h10M14 4.5v5M10 14.5v5',
  doc: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6', quote: 'M4 5h16v11H9l-5 4z', list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01', search: 'M11 4a7 7 0 100 14 7 7 0 000-14M20 20l-4-4', plus: 'M12 5v14M5 12h14', x: 'M6 6l12 12M18 6L6 18', down: 'M6 9l6 6 6-6', left: 'M15 5l-7 7 7 7', right: 'M9 5l7 7-7 7', check: 'M5 12l5 5 9-11', filter: 'M4 5h16l-6 8v6l-4-2v-4z', group: 'M4 5h16M8 10h12M8 15h12M4 10h.01M4 15h.01M4 20h16', star: 'M12 4l2.4 5 5.6.7-4 3.9 1 5.4-5-2.7-5 2.7 1-5.4-4-3.9 5.6-.7z', kanban: 'M4 4h4.5v16H4zM9.8 4h4.5v10H9.8zM15.5 4H20v13h-4.5z', bell: 'M6 16V11a6 6 0 0112 0v5l2 2H4zM10 21h4', chat: 'M4 5h16v11H9l-5 4zM8 9h8M8 12h5', help: 'M12 3a9 9 0 100 18 9 9 0 000-18M9.5 9.5a2.5 2.5 0 114 2c-1 .7-1.5 1-1.5 2M12 16.5h.01', moon: 'M20 14A8 8 0 0110 4a8 8 0 1010 10', sun: 'M12 8a4 4 0 100 8 4 4 0 000-8M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19', user: 'M12 4a4 4 0 100 8 4 4 0 000-8M4 21c1-5 15-5 16 0', print: 'M7 9V3h10v6M7 17H4V9h16v8h-3M7 14h10v7H7z', clip: 'M20 11l-8.5 8.5a5 5 0 01-7-7L13 4a3.3 3.3 0 015 5l-8.500 8.500a1.700 1.700 0 01-2.400-2.400L15 7', trash: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13', open: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6', menu: 'M4 7h16M4 12h16M4 17h16', chart: 'M4 20V4M4 20h16M8 16v-4M12 16V8M16 16v-6', table: 'M4 5h16v14H4zM4 10h16M10 10v9', dots: 'M5 12h.01M12 12h.01M19 12h.01', edit: 'M4 20l1-4L16 5l3 3L8 19z',
  SEA: 'M3 14h18l-2.500 5H6zM6 14V9h5V6h4v8M15 9h3v5', AIR: 'M3 13l8-1 4-8h2l-2 8 4-.5 1.500-2H22l-1 4 1 4h-1.500L19 15.500 15 15l2 6h-2l-4-7-8-1z', ROA: 'M2 6h12v11H2zM14 10h4l4 4v3h-8zM6 17a2 2 0 100 4 2 2 0 000-4M18 17a2 2 0 100 4 2 2 0 000-4', RAIL: 'M6 4h12v13H6zM6 11h12M9 14h.01M15 14h.01M8 17l-3 4M16 17l3 4', COU: 'M4 8h16v12H4zM4 8l3-4h10l3 4M12 4v8',
}
export const Icon = ({ n, size = 18 }) => <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={P[n] || P.box} /></svg>
export const Btn = ({ icon, children, kind = '', ...p }) => <button type="button" className={`btn ${kind} ${children ? '' : 'sq'}`} {...p}>{icon && <Icon n={icon} size={16} />}{tr(children)}</button>

export function Menu({ label, icon, children, kind = 'ghost', align = 'left', title, badge }) {
  const [on, set] = useState(false), ref = useRef()
  useEffect(() => { if (!on) return; const off = e => { if (e.type === 'keydown' ? e.key === 'Escape' : !ref.current?.contains(e.target)) set(false) }; addEventListener('pointerdown', off); addEventListener('keydown', off); return () => { removeEventListener('pointerdown', off); removeEventListener('keydown', off) } }, [on])
  return <div className={`menu ${badge ? 'badge' : ''}`} ref={ref}><Btn icon={icon} kind={kind} aria-expanded={on} aria-label={title} title={title} onClick={() => set(!on)}>{tr(label)}{label && <Icon n="down" size={13} />}</Btn>{badge > 0 && <i>{badge}</i>}{on && <div className={`pop ${align}`} onClick={e => { if (e.target.closest('[data-close]')) set(false) }}>{children}</div>}</div>
}
export const Item = ({ on, children, keep, ...p }) => <button type="button" className="item" {...(keep ? {} : { 'data-close': '' })} {...p}>{on !== undefined && <span className="tick">{on && <Icon n="check" size={14} />}</span>}{tr(children)}</button>

export function Modal({ title, onClose, children, wide, foot }) {
  const ref = useRef()
  useEffect(() => { const d = ref.current; d.showModal(); d.querySelector('.body :is(input, select, textarea)')?.focus(); return () => d.close() }, [])
  return <dialog ref={ref} className={wide ? 'wide' : ''} aria-label={title} onCancel={e => { e.preventDefault(); onClose() }}><header><h2>{tr(title)}</h2><Btn icon="x" kind="ghost" aria-label="Close" onClick={onClose} /></header><div className="body">{children}</div>{foot && <footer>{foot}</footer>}</dialog>
}
export const Empty = ({ title, children }) => <div className="empty"><strong>{tr(title)}</strong>{children && <p>{children}</p>}</div>
export const Problem = ({ text, retry }) => <div className="empty" role="alert"><strong>{text}</strong>{retry && <Btn onClick={retry}>Try again</Btn>}</div>

const TONE = { good: ['Completed', 'Approved', 'Accepted', 'Posted', 'Confirmed', 'Arrived', 'Active', 'Done', 'Resolved', 'Qualified', 'Imported', 'Onboarding Form Received', 'Vendor Bill Approved', 'Vendor Rate Submitted', 'Job Close', 'Available', 'Free', 'Paid', 'Matched', 'Delivered', 'Settled'], bad: ['Cancelled', 'Cancel', 'Rejected', 'Expired', 'Disqualified', 'Vendor Bill Rejected', 'Renegotiate Rejected'], wait: ['Waiting for your rate', 'Pending Vendor Bill Upload', 'To Approve', 'Pricing Team Approval', 'Renegotiate', 'On Hold', 'Vendor Bill Upload - Approval Pending', 'Requested', 'Onboarding Form Sent'], go: ['In Transit', 'Booked', 'HBL Generated', 'Sent', 'Open', 'HAWB Generated', 'HLR Generated', 'Nomination Generated', 'Locked', 'In Use', 'Ext.Booked', 'In Progress', 'Invoiced', 'Dispatched', 'In Store', 'Scanned', 'Vendor Rate Requested'] }
export const State = ({ s }) => (s ? <span className={`state ${Object.keys(TONE).find(t => TONE[t].includes(s)) || ''}`}>{tr(s)}</span> : null)

// ---------- signature: the route strip ----------
const code = (p, l) => /\((\w+)\)$/.exec(p?.name || l?.name || '')?.[1] || (p?.name || l?.name || '—').slice(0, 5).toUpperCase()
const place = (p, l) => (p?.name || l?.name || 'Not set').replace(/ \(\w+\)$/, '')
const STEP = { Created: 0, Draft: 0, Open: 0.1, Requested: 0.05, Booked: 0.14, 'Ext.Booked': 0.25, Confirmed: 0.22, 'HBL Generated': 0.32, 'HAWB Generated': 0.32, 'HLR Generated': 0.32, 'Nomination Generated': 0.32, 'In Transit': 0.62, Arrived: 1, Completed: 1, 'Job Close': 1, Accepted: 1 }
export function Route({ d, big }) {
  const at = STEP[d.state] ?? 0, off = ['Cancelled', 'Rejected', 'Expired'].includes(d.state)
  return <div className={`route ${big ? 'big' : ''} ${off ? 'off' : ''}`} role="img" aria-label={`${place(d.originPort, d.origin)} to ${place(d.destinationPort, d.destination)}, ${d.state}`}>
    <div><b>{code(d.originPort, d.origin)}</b>{big && <span>{place(d.originPort, d.origin)}</span>}</div>
    <div className="track" style={{ '--at': at }}><i /><em><Icon n={d.transportMode || 'box'} size={big ? 22 : 15} /></em></div>
    <div><b>{code(d.destinationPort, d.destination)}</b>{big && <span>{place(d.destinationPort, d.destination)}</span>}</div>
  </div>
}

// ---------- fields ----------
export function RelPicker({ f, value, onChange, id, multi }) {
  const { user, fail } = useApp(), [q, setQ] = useState(null), [rows, setRows] = useState([]), [i, setI] = useState(0), box = useRef(), list = useId()
  const m = MODELS[f.opt], canAdd = q?.trim() && can(user, f.opt, 'create') && m.required.length === 1 && m.required[0] === 'name' && !rows.some(r => r.name.toLowerCase() === q.trim().toLowerCase())
  useEffect(() => { if (q === null) return; let on = true; const t = setTimeout(() => api(`names/${f.opt}?q=${encodeURIComponent(q)}`).then(r => { if (on) { setRows(r); setI(0) } }, fail), 150); return () => { on = false; clearTimeout(t) } }, [q])
  const pick = r => { setQ(null); if (r) onChange(multi ? [...(value || []).filter(v => v.id !== r.id), r] : r) }
  const add = async () => { try { const d = await api('m/' + f.opt, { name: q.trim(), ...(f.opt === 'org' ? { partyTypes: [f.key === 'carrierAgent' ? 'Carrier Agent' : /vendor|creditor|transporter|carrier/i.test(f.key) ? 'Vendor' : 'Customer'] } : {}) }); pick({ id: d._id, name: d.display }) } catch (e) { fail(e) } }
  const key = e => { if (q === null) { if (e.key === 'ArrowDown') setQ(''); return } if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setI(x => Math.max(0, Math.min(rows.length - 1, x + (e.key === 'ArrowDown' ? 1 : -1)))) } else if (e.key === 'Enter') { e.preventDefault(); rows[i] ? pick(rows[i]) : canAdd && add() } else if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); setQ(null) } }
  return <div className="rel" ref={box} onBlur={e => { if (!box.current.contains(e.relatedTarget)) setQ(null) }}>
    {multi && (value || []).map(v => <span className="tag" key={v.id}>{v.name}<button type="button" aria-label={`Remove ${v.name}`} onClick={() => onChange(value.filter(x => x.id !== v.id))}>×</button></span>)}
    <input id={id} role="combobox" aria-expanded={q !== null} aria-controls={list} aria-label={f.label} autoComplete="off" value={q ?? (multi ? '' : value?.name || '')} placeholder={`Choose ${m.one.toLowerCase()}`} onFocus={e => { setQ(''); e.target.select() }} onChange={e => { setQ(e.target.value) }} onKeyDown={key} />
    {!multi && value && <button type="button" className="clear" aria-label={`Clear ${f.label}`} onClick={() => { onChange(null); setQ(null) }}>×</button>}
    {q !== null && <ul id={list} role="listbox" className="pop">{value && !multi && <li className="muted">Now: {value.name}</li>}{rows.map((r, n) => <li key={r.id} role="option" tabIndex={-1} aria-selected={n === i} onPointerDown={e => { e.preventDefault(); pick(r) }}>{r.name}</li>)}{!rows.length && !canAdd && <li className="muted">No match</li>}{canAdd && <li role="option" tabIndex={-1} aria-selected={!rows.length} onPointerDown={e => { e.preventDefault(); add() }}>Create “{q.trim()}”</li>}</ul>}
  </div>
}
// A CSV or Excel file that the user chose. An Excel file comes back as a book with sheets, a CSV file as text.
export const TABLES = '.csv,text/csv,.xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
export async function readTable(file) {
  if (file.size > 1e7) throw new Error('Choose a file of at most 10 MB'); const b = new Uint8Array(await file.arrayBuffer())
  return isXlsx(b) || isOldExcel(b) ? { book: await openXlsx(b) } : { text: new TextDecoder().decode(b) }
}
function TableInput({ f, p, onChange }) {
  const { fail } = useApp(), [book, setBook] = useState(null), [at, setAt] = useState('')
  const open = async (b, name) => { setAt(name); onChange(name ? plainCsv(await b.rows(name)) : '') }
  const take = async e => { const x = e.target.files[0]; if (!x) return; setBook(null); try {
    const r = await readTable(x); f.onFile?.(x.name); if (!r.book) return onChange(r.text)
    setBook(r.book); const want = f.sheet?.trim().toLowerCase(), hit = want ? r.book.sheets.find(s => s.toLowerCase() === want) : r.book.sheets[0]; await open(r.book, hit || ''); if (!hit) fail(new Error(`This file has no sheet named "${f.sheet}". Choose the sheet to read.`))
  } catch (err) { onChange(''); fail(err) } }
  return <><input type="file" accept={TABLES} aria-label="Choose an Excel or CSV file" onChange={take} />{book && (book.sheets.length > 1 || !at) && <select aria-label="Sheet" value={at} onChange={e => open(book, e.target.value).catch(fail)}><option value="">Choose a sheet</option>{book.sheets.map(s => <option key={s}>{s}</option>)}</select>}<textarea rows={7} className="mono" {...p} placeholder={'Name,Email,Country'} /></>
}
function Tags({ f, value = [], onChange, id }) {
  const [t, set] = useState(''), free = f.opt === 'shipTag', hints = useId(), opts = free ? [] : LISTS[f.opt] || [], v = value || []
  if (opts.length) return <div className="checks">{opts.map(o => <label key={o}><input type="checkbox" checked={v.includes(o)} onChange={() => onChange(v.includes(o) ? v.filter(x => x !== o) : [...v, o])} />{o}</label>)}</div>
  const add = () => { if (t.trim()) { onChange([...new Set([...v, t.trim()])]); set('') } }
  return <div className="rel">{v.map(x => <span className="tag" key={x}>{x}<button type="button" aria-label={`Remove ${x}`} onClick={() => onChange(v.filter(y => y !== x))}>×</button></span>)}{free && <datalist id={hints}>{choices(f.opt).map(([k]) => <option key={k} value={k} />)}</datalist>}<input id={id} list={free ? hints : undefined} aria-label={f.label} value={t} placeholder="Type, then press Enter" onChange={e => set(e.target.value)} onBlur={add} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add() } }} /></div>
}
// A PDF or text file is turned into text on the server, so it can be checked and corrected before it is used.
function DocInput({ p, onChange }) {
  const { fail } = useApp(), [busy, setBusy] = useState(false), [scan, setScan] = useState(false)
  return <><input type="file" disabled={busy} accept=".pdf,.txt,.png,.jpg,.jpeg,application/pdf,text/plain,image/png,image/jpeg" aria-label="Choose a PDF, text file, photo or scan" onChange={async e => { const x = e.target.files[0]; if (!x) return; setBusy(true); setScan(false); try { const r = await api('read-text', x); setScan(r.scanned); onChange(r.text) } catch (err) { fail(err) } finally { setBusy(false) } }} />{busy && <p role="status">Reading the file. A photo or scan can take a minute.</p>}{scan && <p className="hint" role="status">This text was read from a picture. Compare every number with the original before you continue.</p>}<textarea rows={9} className="mono" {...p} placeholder="The text of the document appears here. You can also paste it." /></>
}
// A picture from this device is made smaller here and kept in the record. An address of a picture on the web works too.
const SIDE = 480, isPicture = v => /^(https?:\/\/|data:image\/)/.test(v || '')
async function shrink(file) {
  const bmp = await createImageBitmap(file).catch(() => { throw new Error('This file is not a picture the browser can read. Use PNG, JPG or WebP.') }), by = Math.min(1, SIDE / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(bmp.width * by)); c.height = Math.max(1, Math.round(bmp.height * by)); c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); bmp.close(); return c.toDataURL('image/webp', 0.85)
}
function PictureInput({ f, id, value, onChange }) {
  const { fail } = useApp(), own = value?.startsWith('data:')
  return <div className="picture">{isPicture(value) && <img src={value} alt={f.label} />}<input id={id} type="file" accept="image/png,image/jpeg,image/webp" onChange={async e => { const x = e.target.files[0]; e.target.value = ''; if (x) try { onChange(await shrink(x)) } catch (err) { fail(err) } }} />{!own && <input type="url" aria-label={`${f.label}: web address`} placeholder="or an address: https://" value={value || ''} onChange={e => onChange(e.target.value || null)} />}{value && <button type="button" className="btn ghost" onClick={() => onChange(null)}>Remove picture</button>}</div>
}
// The square code of a registered e-invoice, drawn as one path.
export function Qr({ text, size = 150, label = 'E-invoice code' }) {
  const [n, path] = useMemo(() => { try { const q = qrcode(0, text.length > 300 ? 'L' : 'M'); q.addData(text); q.make(); const n = q.getModuleCount(); let p = ''; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) p += `M${x} ${y}h1v1h-1z`; return [n, p] } catch { return [0, ''] } }, [text]) // too long for a code: nothing is drawn
  return n > 0 && <svg className="qr" width={size} height={size} viewBox={`-4 -4 ${n + 8} ${n + 8}`} role="img" aria-label={label}><path fill="#fff" d={`M-4 -4h${n + 8}v${n + 8}h-${n + 8}z`} /><path fill="#000" shapeRendering="crispEdges" d={path} /></svg>
}
// A text box that offers the entries of a list and still takes any other text.
function Suggest({ f, value, p }) { const id = useId(); return <><input type="text" {...p} list={id} /><datalist id={id}>{choices(f.opt, value).map(([k, l]) => <option key={k} value={l} />)}</datalist></> }
export function Input({ f, value, onChange, id, states, bare }) {
  const p = { id, 'aria-label': bare ? f.label : undefined, value: value ?? '', onChange: e => onChange(e.target.value === '' ? null : e.target.value) }
  switch (f.type) {
    case 'num': case 'money': return <input type="number" step="any" {...p} onChange={e => onChange(e.target.value === '' ? null : +e.target.value)} onWheel={e => e.target.blur()} />
    case 'date': return <input type="date" {...p} />; case 'dt': return <input type="datetime-local" {...p} />
    case 'bool': return <input type="checkbox" className="switch" id={id} aria-label={bare ? f.label : undefined} checked={!!value} onChange={e => onChange(e.target.checked)} />
    case 'sel': return <select {...p}><option value="">{f.blank}</option>{choices(f.opt, value).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
    case 'state': return <select {...p}><option value="">Choose a status</option>{Array.isArray(states) ? states.map(s => <option key={s}>{s}</option>) : Object.entries(states).map(([l, g]) => g.length > 0 && <optgroup key={l} label={l}>{g.map(s => <option key={s}>{s}</option>)}</optgroup>)}</select>
    case 'image': return <PictureInput {...{ f, id, value, onChange }} />
    case 'doc': return <DocInput {...{ p, onChange }} />
    case 'radio': return <div className="radios" role="radiogroup" aria-label={f.label}>{listEntries(f.opt).map(([k, l]) => <label key={k}><input type="radio" name={id || f.key} checked={value === k} onChange={() => onChange(k)} />{l}</label>)}</div>
    case 'rel': return <RelPicker {...{ f, value, onChange, id }} />; case 'rels': return <RelPicker multi {...{ f, value, onChange, id }} />; case 'tags': return <Tags {...{ f, value, onChange, id }} />
    case 'area': return <textarea rows={2} {...p} />; case 'email': return <input type="email" {...p} />; case 'password': return <input type="password" autoComplete="new-password" minLength={8} {...p} />
    case 'csv': return <TableInput {...{ f, p, onChange }} />
    default: return f.opt && LISTS[f.opt] ? <Suggest {...{ f, value, p }} /> : <input type="text" {...p} />
  }
}
export function Field({ f, rec, edit, onChange, states, locked }) {
  const id = useId(), v = rec[f.key]
  if (!visible(f.cond, rec)) return null
  if (!edit || locked) return <div className="field"><label>{tr(f.label)}</label><div className={`val ${isLong(f) ? 'long' : ''}`}>{f.type === 'qr' && v ? <><Qr text={v} /><p className="mono wrap">{v}</p></> : f.type === 'image' ? (isPicture(v) ? <img className="pic" src={v} alt={f.label} /> : <span className="none">—</span>) : f.type === 'rel' && v ? <a href={`#/m/${f.opt}/${v.id}`}>{v.name}</a> : f.type === 'text' && /^https?:\/\//.test(v || '') ? <a href={v} target="_blank" rel="noopener noreferrer">{v}</a> : f.type === 'tags' ? v?.map(t => <span className="tag" key={t}>{t}</span>) : show(f, v) || <span className="none">—</span>}</div></div>
  return <div className="field edit"><label htmlFor={id}>{tr(f.label)}</label><div><Input {...{ f, id, states }} value={v} onChange={x => onChange(f.key, x)} /></div></div>
}
const isLong = f => f.type === 'area'
