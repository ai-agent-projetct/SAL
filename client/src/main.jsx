import '@fontsource/barlow/400.css'; import '@fontsource/barlow/500.css'; import '@fontsource/barlow/600.css'; import '@fontsource/barlow-condensed/600.css'
import './style.css'
import { Component, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { DASHBOARDS, HIDDEN, LISTS, MASTER_LIST, MENUS, MODELS, REPORT_LABELS } from '../../shared/schema.js'
import { api, chosenYear, go, setDateFormat, setLanguage, setTimeZone, store, t as tr, titleOf, today, useRoute } from './api.js'
import { Board, fromDash } from './board.jsx'
import { Actions, Report, Targets } from './dash.jsx'
import { Form } from './form.jsx'
import { List } from './list.jsx'
import { Portal } from './portal.jsx'
import { Print } from './print.jsx'
import { About, Activities, Companies, Preferences, Shortcuts, TalkWindow, Talks } from './top.jsx'
import { Btn, Ctx, Icon, Item, Menu, Modal } from './ui.jsx'

const itemsOf = menus => menus.flatMap(s => s.groups.flatMap(g => g[1].filter(i => i[1]).map(i => ({ label: i[0], to: i[1], section: s }))))
// The menu of this user: all of it, or only what the Access Menus of the groups name; never what the user may not open.
function menusFor(user) {
  if (!user || user.portal) return MENUS; const only = user.role !== 'Administrator' && user.menus?.length ? user.menus : null, shown = to => { const [type, k] = to.split('?')[0].split('/'); return type === 'm' ? user.access?.[k]?.read !== false : !user.limited || to === 'd/actions' }
  const list = MENUS.map(s => ({ ...s, groups: s.groups.filter(g => !only || only.includes(s.label) || only.includes(`${s.label} › ${g[0]}`)).map(g => [g[0], g[1].filter((i, n) => (i[1] ? shown(i[1]) : g[1][n + 1]?.[1]))]).filter(g => g[1].some(i => i[1])) })).filter(s => s.groups.length)
  return (list.length ? list : MENUS.slice(0, 1)).map(s => { const all = itemsOf([s]); return all.some(i => i.to.split('?')[0] === s.home) ? s : { ...s, home: all[0]?.to || s.home } })
}
const Mark = () => <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true"><path d="M7 16h18" stroke="currentColor" strokeWidth="2.5" /><circle cx="7" cy="16" r="3.500" fill="currentColor" /><circle cx="25" cy="16" r="3.500" fill="var(--amber)" /></svg>

function Login({ onDone }) {
  const [forgot, setForgot] = useState(false), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const submit = async e => { e.preventDefault(); setBusy(true); setError(''); try { await api('login', Object.fromEntries(new FormData(e.target))); onDone() } catch (x) { setError(x.message); setBusy(false) } }
  if (forgot) return <Forgot onBack={() => setForgot(false)} />
  return <main className="login"><form onSubmit={submit}><h1><Mark />Portlane</h1><p>Freight for live events, from quote to final bill.</p><label>Email<input name="email" type="email" autoComplete="username" required autoFocus /></label><label>Password<input name="password" type="password" autoComplete="current-password" required /></label>{error && <p className="error" role="alert">{error}</p>}<button className="btn primary" disabled={busy}>{busy ? 'Signing in' : 'Sign in'}</button><button type="button" className="btn ghost" onClick={() => setForgot(true)}>Forgot password?</button></form>
    <Art /></main>
}
function Forgot({ onBack }) {
  const [sent, setSent] = useState(false), [error, setError] = useState('')
  const submit = async e => { e.preventDefault(); setError(''); try { await api('forgot', Object.fromEntries(new FormData(e.target))); setSent(true) } catch (x) { setError(x.message) } }
  return <main className="login"><form onSubmit={submit}><h1><Mark />Forgot password</h1>{sent ? <p role="status">If this email belongs to an account, the administrators now see your request. One of them will give you a link to set a new password.</p> : <><p>Your administrator gets the request and gives you a link to set a new password.</p><label>Email<input name="email" type="email" autoComplete="username" required autoFocus /></label>{error && <p className="error" role="alert">{error}</p>}<button className="btn primary">Send request</button></>}<button type="button" className="btn ghost" onClick={onBack}>Back to sign in</button></form><Art /></main>
}
function Reset({ token, onDone }) {
  const [done, setDone] = useState(false), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const submit = async e => { e.preventDefault(); const v = Object.fromEntries(new FormData(e.target)); if (v.password !== v.again) return setError('The two new passwords are not the same'); setBusy(true); setError(''); try { await api('reset', { token, password: v.password }); setDone(true) } catch (x) { setError(x.message) } finally { setBusy(false) } }
  return <main className="login"><form onSubmit={submit}><h1><Mark />New password</h1>{done ? <p role="status">Your password is changed.</p> : <><label>New password<input name="password" type="password" autoComplete="new-password" minLength={8} required autoFocus /></label><label>New password again<input name="again" type="password" autoComplete="new-password" required /></label><p>At least 8 characters, with letters and numbers.</p>{error && <p className="error" role="alert">{error}</p>}<button className="btn primary" disabled={busy}>Save password</button></>}<button type="button" className="btn ghost" onClick={onDone}>{done ? 'Sign in' : 'Back to sign in'}</button></form><Art /></main>
}
const Art = () => <div className="login-art" aria-hidden="true">{[['JEA', 'HAM', 'SEA', 0.62], ['DXB', 'LHR', 'AIR', 0.35], ['RTM', 'BCN', 'ROA', 0.8], ['SIN', 'SYD', 'SEA', 0.2]].map(([a, b, m, at]) => <div className="route big" key={a}><div><b>{a}</b></div><div className="track" style={{ '--at': at }}><i /><em><Icon n={m} size={26} /></em></div><div><b>{b}</b></div></div>)}</div>

const asYear = y => (y ? { id: y._id, name: y.name, from: y.from, to: y.to } : null)
// After the password: which company and which year to work in. The last choice is already filled in.
function Workplace({ me, onDone }) {
  const last = [].concat(store.get('company', me.user.company?.id ?? ''))[0], y = chosenYear(), t = today()
  const submit = e => { e.preventDefault(); const v = new FormData(e.target); onDone(v.get('company') && +v.get('company'), asYear(me.years.find(x => x._id === +v.get('year')))) }
  return <main className="login"><form onSubmit={submit}><h1><Mark />Welcome, {me.user.name.split(' ')[0]}</h1><p>Choose where you work today. You can change both at the top of every page.</p><label>Company<select name="company" autoFocus defaultValue={me.companies.some(c => c._id === last) ? last : ''}><option value="">All companies</option>{me.companies.map(c => <option key={c._id} value={c._id}>{c.name}</option>)}</select></label><label>Fiscal year<select name="year" defaultValue={(me.years.find(x => x._id === y?.id) || me.years.find(x => x.from <= t && x.to >= t))?._id ?? ''}><option value="">Calendar year</option>{me.years.map(x => <option key={x._id} value={x._id}>{x.name}</option>)}</select></label><button className="btn primary">Continue</button></form><Art /></main>
}

function Password({ forced, onClose, onDone }) {
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const submit = async e => { e.preventDefault(); const v = Object.fromEntries(new FormData(e.target)); if (v.password !== v.again) return setError('The two new passwords are not the same'); setBusy(true); setError(''); try { await api('password', v); onDone() } catch (x) { setError(x.message) } finally { setBusy(false) } }
  const form = <form className="portal-form one" onSubmit={submit}>{forced && <p>Your password has expired. Choose a new one to continue.</p>}<label>Current password<input name="old" type="password" autoComplete="current-password" required autoFocus /></label><label>New password<input name="password" type="password" autoComplete="new-password" minLength={8} required /></label><label>New password again<input name="again" type="password" autoComplete="new-password" required /></label><p className="muted">At least 8 characters, with letters and numbers. Other devices are signed out.</p>{error && <p className="error" role="alert">{error}</p>}<button className="btn primary" disabled={busy}>Change password</button></form>
  return forced ? <main className="page narrow"><h1>New password</h1>{form}</main> : <Modal title="Change password" onClose={onClose}>{form}</Modal>
}
function Palette({ onClose, fail, items: ITEMS, section, onTalk }) {
  const [typed, setTyped] = useState(''), [docs, setDocs] = useState([]), [i, setI] = useState(0), sign = /^[@#/]/.exec(typed)?.[0], q = typed.slice(sign ? 1 : 0)
  useEffect(() => { if (sign ? sign === '/' : q.trim().length < 2) return setDocs([]); let on = true; const talk = body => () => api('talk', body).then(onTalk, fail); const t = setTimeout(() => (sign === '@' ? api(`names/user?f=Internal Users&q=${encodeURIComponent(q)}`).then(r => [r.map(u => ({ label: u.name, to: '@' + u.id, kind: 'User', run: talk({ user: u.id }) }))]) : sign === '#' ? api('talk').then(r => [r.filter(c => c.kind === 'channel' && c.name.includes(q.toLowerCase())).map(c => ({ label: '# ' + c.name, to: c.id, kind: 'Channel', run: () => onTalk(c) }))]) : Promise.all(['house', 'master', 'job', 'quote', 'org', 'proforma', 'bill'].map(k => api(`names/${k}?q=${encodeURIComponent(q)}`).then(r => r.slice(0, 4).map(x => ({ label: x.name, to: `m/${k}/${x.id}`, kind: MODELS[k].one })))))).then(r => on && setDocs(r.flat()), fail), 200); return () => { on = false; clearTimeout(t) } }, [typed])
  const words = q.toLowerCase().split(/\s+/), menu = sign === '@' || sign === '#' ? [] : ITEMS.filter(x => (typed || x.section === section) && words.every(w => `${x.section.label} ${x.label} ${tr(x.label)}`.toLowerCase().includes(w))).slice(0, sign ? 30 : 10).map(x => ({ ...x, label: tr(x.label), kind: tr(x.section.label), keys: nth(ITEMS, section, x) })), all = [...menu, ...docs], pick = x => { onClose(); x.run ? x.run() : go(x.to) }
  return <Modal title="Go to" onClose={onClose}><input className="big-input" autoFocus placeholder="Page, shipment, quote, customer" aria-label="Search everything" value={typed} onChange={e => { setTyped(e.target.value); setI(0) }} onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); setI(Math.min(all.length - 1, i + 1)) } if (e.key === 'ArrowUp') { e.preventDefault(); setI(Math.max(0, i - 1)) } if (e.key === 'Enter' && all[i]) pick(all[i]) }} /><ul className="results">{all.map((x, n) => <li key={x.to + x.kind}><button className={n === i ? 'on' : ''} aria-keyshortcuts={x.keys} onMouseEnter={() => setI(n)} onClick={() => pick(x)}>{x.label}<span>{x.kind}{x.keys && <kbd>{x.keys.replace('+', ' ')}</kbd>}</span></button></li>)}{!all.length && <li className="muted">No match</li>}</ul><p className="muted">Tip: start with <b>@</b> for colleagues, <b>#</b> for channels and <b>/</b> for pages only.</p></Modal>
}
function Side({ section, path, filter, onPick, items: ITEMS }) {
  const [q, setQ] = useState(''), [pins, setPins] = useState(() => store.get('pins', [])); useEffect(() => setQ(''), [section.key])
  const here = ITEMS.find(i => i.to === path + (filter ? `?f=${filter}` : '')) || ITEMS.find(i => i.section === section && i.to.split('?')[0] === path), pinned = here && pins.includes(here.to), toggle = () => { const p = pinned ? pins.filter(x => x !== here.to) : [...pins, here.to]; store.set('pins', p); setPins(p) }, mine = ITEMS.filter((i, n) => pins.includes(i.to) && ITEMS.findIndex(x => x.to === i.to) === n)
  return <nav className="side" aria-label={section.label}><h2>{tr(section.label)}</h2>{here && <button type="button" className="pin" aria-pressed={!!pinned} onClick={toggle}><Icon n="star" size={16} /><span>{pinned ? 'Unpin' : 'Pin'} {here.label}</span></button>}{ITEMS.filter(i => i.section === section).length > 14 && <input type="search" placeholder={tr('Find a page')} aria-label="Find a page" value={q} onChange={e => setQ(e.target.value)} />}<div className="side-scroll">{mine.length > 0 && !q && <div><h3>{tr('Pinned')}</h3>{mine.map(i => <a key={i.to} href={'#/' + i.to} onClick={onPick}>{tr(i.label)}</a>)}</div>}{section.groups.map(([title, items], n) => { const list = items.filter(i => !q || (i[1] && `${i[0]} ${tr(i[0])}`.toLowerCase().includes(q.toLowerCase()))); return list.length > 0 && <div key={n}>{title && <h3>{tr(title)}</h3>}{list.map(([l, to], j) => (to ? <a key={to + j} href={'#/' + to} aria-keyshortcuts={nth(ITEMS, section, ITEMS.find(i => i.section === section && i.to === to))} aria-current={to === here?.to ? 'page' : undefined} onClick={onPick}>{tr(l)}</a> : <h4 key={l}>{tr(l.slice(1))}</h4>))}</div> })}</div></nav>
}
class Guard extends Component { state = {}; static getDerivedStateFromError(e) { return { e } } componentDidCatch(e) { console.error(e) } render() { return this.state.e ? <div className="empty" role="alert"><strong>This screen could not be shown.</strong><p>Your saved data is safe. Reload the page to continue.</p><Btn onClick={() => location.reload()}>Reload</Btn></div> : this.props.children } }

// Every shortcut is written on its own button; the window on top goes first.
function shortcut(e) {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
  const at = [...document.querySelectorAll('dialog[open]')].at(-1) || document, el = at.querySelector(`[aria-keyshortcuts="Alt+${e.code.replace(/^(Key|Digit)/, '')}"]:not(:disabled)`); if (!el) return
  e.preventDefault(); el.matches('input') ? el.focus() : el.click()
}
const nth = (items, section, x) => { const n = items.filter(i => i.section === section).indexOf(x); return n >= 0 && n < 9 ? 'Alt+' + (n + 1) : undefined }
function App() {
  const [me, setMe] = useState(undefined), [toasts, setToasts] = useState([]), [company, setCompany] = useState(() => [].concat(store.get('company', [])).filter(Boolean)), [theme, setTheme] = useState(store.get('theme', matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')), [palette, setPalette] = useState(false), [drawer, setDrawer] = useState(false), [pass, setPass] = useState(false), route = useRoute(), n = useRef(0), [last, setLast] = useState('dashboard')
  const [year, setYear] = useState(chosenYear), [entering, setEntering] = useState(false), pickCompany = v => { store.set('company', v); setCompany(v) }, [talk, setTalk] = useState(null), [box, setBox] = useState(null), pickYear = y => { store.set('year', y); setYear(y) }
  const load = () => api('me').then(d => { Object.assign(LISTS, d.lists); for (const k of Object.keys(HIDDEN)) delete HIDDEN[k]; Object.assign(HIDDEN, d.hidden); setLanguage(d.language); setDateFormat(d.settings?.dateFormat); if (d.years) { const old = chosenYear(), y = asYear(d.years.find(x => x._id === old?.id)); if (JSON.stringify(old) !== JSON.stringify(y)) pickYear(y); const had = [].concat(store.get('company', [])).filter(Boolean), kept = had.filter(i => d.companies.some(c => c._id === i)); if (kept.length !== had.length) pickCompany(kept) } setTimeZone(d.user.timezone); setMe(d) }, e => { if (e.message === 'Sign in to continue') setMe(null); else toast(e.message, 'bad') })
  const toast = (text, tone) => { const id = ++n.current; setToasts(t => [...t.slice(-3), { id, text, tone }]); setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), tone ? 8000 : 3500) }
  useEffect(() => { load(); const out = () => setMe(null), key = e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette(p => !p) } else shortcut(e) }; addEventListener('signed-out', out); addEventListener('keydown', key); return () => { removeEventListener('signed-out', out); removeEventListener('keydown', key) } }, [])
  useEffect(() => { const el = document.querySelector('link[rel=icon]'); el.dataset.own ??= el.href; el.href = me?.companies?.find(c => company.length === 1 && c._id === company[0])?.favicon || el.dataset.own }, [me, company])
  useEffect(() => { document.documentElement.dataset.theme = theme; store.set('theme', theme) }, [theme])
  const parts = route.parts, base = parts.slice(0, 2).join('/')
  const menus = useMemo(() => menusFor(me?.user), [me]), items = useMemo(() => itemsOf(menus), [menus])
  const from = fromDash(route.query), section = useMemo(() => { if (from) return menus.find(s => s.key === 'dashboard') || menus[0]; const own = menus.find(s => s.key === last), has = s => s?.groups.some(g => g[1].some(i => i[1]?.split('?')[0] === base)); return has(own) ? own : menus.find(has) || own || menus[0] }, [base, last, menus, !!from]), tabs = section.key === 'dashboard' && section.groups[0][1]
  useEffect(() => { setLast(section.key) }, [section]); useEffect(() => { document.title = `${titleOf(parts) || 'Home'} · Portlane` }, [base])
  useEffect(() => { if (me && !me.portal && !route.path) go(menus[0].home, true) }, [me, route.path])
  const ctx = { user: me?.user, me, company, toast, fail: e => toast(e.message, 'bad'), refresh: load }
  const toaster = <div className="toasts" aria-live="polite">{toasts.map(t => <div key={t.id} className={t.tone}>{t.text}</div>)}</div>
  if (parts[0] === 'reset') return <><Reset token={parts[1]} onDone={() => { go('', true); load() }} />{toaster}</>
  if (me === undefined) return <>{<div className="loading" role="status">Loading</div>}{toaster}</>
  if (!me) return <><Login onDone={() => { setEntering(true); load() }} />{toaster}</>
  if (me.mustChange) return <><Password forced onDone={load} />{toaster}</>
  if (entering && !me.portal) return <><Workplace me={me} onDone={(c, y) => { pickCompany(c ? [c] : []); pickYear(y); setEntering(false) }} />{toaster}</>
  const out = <Item onClick={async () => { try { await api('logout', {}); go('', true); setMe(null) } catch (e) { ctx.fail(e) } }}>Sign out</Item>, change = <Item onClick={() => setPass(true)}>Change password</Item>, passDialog = pass && <Password onClose={() => setPass(false)} onDone={() => { setPass(false); toast('Password changed') }} />
  const shade = <Btn icon={theme === 'dark' ? 'sun' : 'moon'} kind="ghost" aria-label={theme === 'dark' ? 'Light mode' : 'Dark mode'} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} />, account = <Menu icon={me.user.image ? undefined : 'user'} label={me.user.image && <img className="face" src={me.user.image} alt="" />} title="Account" align="right"><div className="who-am"><b>{me.user.name}</b><span>{me.user.role}</span></div>{me.portal && me.languages?.length > 1 && <div className="sub"><label>{tr('Language')}<select value={me.language?.id ?? ''} onChange={async e => { try { await api('me/language', { id: e.target.value || null }); await load() } catch (x) { ctx.fail(x) } }}><option value="">English</option>{me.languages.filter(l => l.name !== 'English').map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label></div>}{!me.portal && <><Item onClick={() => setBox('shortcuts')}>Shortcuts</Item><Item onClick={() => setBox('preferences')}>Preferences</Item><Item onClick={() => setBox('about')}>About</Item></>}{me.portal && change}{out}</Menu>
  if (me.portal) return <Ctx value={ctx}><Guard key={route.key}><Portal parts={parts} query={route.query} mark={<Mark />} tools={<>{shade}{account}</>} /></Guard>{passDialog}{toaster}</Ctx>
  const [type, a, b] = parts
  if (type === 'print' && MODELS[a]) return <Ctx value={ctx}><Guard key={`${a}/${b}/${route.query.doc}`}><Print k={a} id={b} name={route.query.doc} /></Guard>{toaster}</Ctx>
  const lost = <div className="empty"><strong>That page does not exist.</strong><a href={'#/' + menus[0].home}>Go to the first page</a></div>
  const screen = type === 'm' && Object.hasOwn(MODELS, a) ? (b ? <Form k={a} id={b} query={route.query} /> : <List k={a} query={route.query} />) : type === 'r' && REPORT_LABELS[a] ? <Report name={a} query={route.query} /> : type === 'd' ? a === 'actions' ? <Actions /> : a === 'target' ? <Targets /> : Object.hasOwn(DASHBOARDS, a) ? <Board name={a} query={route.query} /> : lost : lost
  return <Ctx value={ctx}><div className={`shell ${drawer ? 'open' : ''} ${tabs ? 'tabbed' : ''}`}>
    <nav className="rail" aria-label="Sections"><a className="logo" href={'#/' + menus[0].home} aria-label="Portlane home"><Mark /></a>{menus.map(s => <a key={s.key} href={'#/' + s.home} aria-current={s === section ? 'true' : undefined} onClick={() => setLast(s.key)}><Icon n={s.icon} size={20} /><span>{tr(s.label)}</span></a>)}</nav>
    <Side items={items} filter={route.query.f} section={section} path={base} onPick={() => setDrawer(false)} />{drawer && <button className="scrim" aria-label="Close menu" onClick={() => setDrawer(false)} />}
    <div className="work"><header className="top"><span className="burger"><Btn icon="menu" kind="ghost" aria-label="Menu" onClick={() => setDrawer(true)} /></span>{tabs ? <><b className="in">{tr(section.label)}</b><nav className="dash-tabs" aria-label={tr(section.label)}>{tabs.map(([l, to]) => <a key={to} href={'#/' + to} aria-current={(from ? 'd/' + from.name : base) === to ? 'page' : undefined}>{tr(l)}</a>)}</nav></> : <div className="crumb"><span>{tr(section.label)}</span><b>{tr(titleOf(parts))}</b></div>}<button className="jump" onClick={() => setPalette(true)}><Icon n="search" size={15} /><span>{tr('Go to page or record')}</span><kbd>Ctrl K</kbd></button><span className="grow" />
      <Companies all={me.companies} chosen={company} onPick={pickCompany} />
      {me.years.length > 0 && <select className="company year" aria-label="Fiscal year" value={year?.id ?? ''} onChange={e => pickYear(asYear(me.years.find(y => y._id === +e.target.value)))}><option value="">{tr('Calendar year')}</option>{me.years.map(y => <option key={y._id} value={y._id}>{y.name}</option>)}</select>}
      <Talks onOpen={setTalk} open={talk} />
      <Menu icon="help" title="Support ticket" align="right"><Item onClick={() => go('m/ticket/new')}>Raise a ticket</Item><Item onClick={() => go('m/ticket')}>View tickets</Item></Menu>
      <Activities />
      {shade}{account}</header>      <main id="main" key={base}><Guard key={type === 'm' ? route.key : type === 'd' ? base : `${route.key}|${year?.id}`}>{screen}</Guard></main></div></div>{palette && <Palette items={items} section={section} onTalk={setTalk} fail={ctx.fail} onClose={() => setPalette(false)} />}{talk && <TalkWindow key={talk.id || 'new'} talk={talk} onOpen={setTalk} />}{box === 'shortcuts' && <Shortcuts onClose={() => setBox(null)} />}{box === 'about' && <About mark={<Mark />} onClose={() => setBox(null)} />}{box === 'preferences' && <Preferences onClose={() => setBox(null)} onPassword={() => { setBox(null); setPass(true) }} />}{passDialog}{toaster}</Ctx>
}
createRoot(document.getElementById('root')).render(<App />)
