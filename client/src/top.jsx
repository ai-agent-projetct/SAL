// The menus and windows of the top bar: conversations, activities, companies, shortcuts, preferences and about.
import { useEffect, useRef, useState } from 'react'
import { MODELS } from '../../shared/schema.js'
import { version } from '../../package.json'
import { api, go, stamp, t as tr, useLoad } from './api.js'
import { Btn, Empty, Field, Item, Menu, Modal, Problem, useApp } from './ui.jsx'

// ponytail: asks the server again every few seconds; push the messages if many people chat at the same time
const useEvery = (seconds, fn) => { const f = useRef(fn); f.current = fn; useEffect(() => { const t = setInterval(() => document.hidden || f.current(), seconds * 1000); return () => clearInterval(t) }, [seconds]) }

export function Talks({ open, onOpen }) {
  const { me, fail } = useApp(), { data = [], reload } = useLoad(() => api('talk'), [open]), [tab, setTab] = useState('All'); useEvery(20, reload)
  const unread = data.reduce((n, c) => n + c.unread, 0), kind = { Chat: 'chat', Channels: 'channel' }[tab], list = data.filter(c => !kind || c.kind === kind)
  const channel = async e => { e.preventDefault(); try { onOpen(await api('talk', { channel: new FormData(e.target).get('name') })) } catch (x) { fail(x) } }
  return <Menu icon="chat" title={`Conversations (${unread} unread)`} badge={unread} align="right"><div className="talk-tabs"><div className="seg">{['All', 'Chat', 'Channels'].map(x => <button key={x} type="button" aria-pressed={tab === x} onClick={() => setTab(x)}>{tr(x)}</button>)}</div><button type="button" className="link" data-close="" onClick={() => onOpen({})}>{tr('New message')}</button></div>
    <div className="scroll">{list.map(c => <Item key={c.id} onClick={() => onOpen(c)}><span className="msg"><b>{c.kind === 'channel' && '# '}{c.name}{c.unread > 0 && <em>{c.unread}</em>}{c.at && <time dateTime={c.at}>{stamp(c.at)}</time>}</b>{c.last || tr('No messages yet')}</span></Item>)}{tab === 'Chat' && !list.length && <p className="muted">{tr('No chats yet. Choose New message to write to a colleague.')}</p>}
      {tab === 'All' && me.messages.length > 0 && <><h3>On records</h3>{me.messages.map(x => <Item key={x._id} onClick={() => go(`m/${x.model}/${x.id}`)}><span className="msg"><b>{x.user}<time dateTime={x.at}>{stamp(x.at)}</time></b>{x.text.slice(0, 90)}</span></Item>)}</>}</div>
    {tab === 'Channels' && <form className="sub" onSubmit={channel}><label>{tr('New channel')}<input name="name" required maxLength={40} placeholder="For example customs" /></label><Btn type="submit">Create channel</Btn></form>}</Menu>
}
export function TalkWindow({ talk, onOpen }) {
  const { fail, user } = useApp(), [text, setText] = useState(''), [q, setQ] = useState(''), end = useRef()
  const { data, error, reload } = useLoad(() => (talk.id ? api('talk/' + talk.id) : api(`names/user?f=Internal Users&q=${encodeURIComponent(q)}`)), [talk.id, q]); useEvery(5, () => talk.id && reload())
  useEffect(() => { if (talk.id) end.current?.scrollIntoView({ block: 'nearest' }) }, [data?.length])
  const send = async e => { e.preventDefault(); if (!text.trim()) return; try { await api('talk/' + talk.id, { text }); setText(''); reload() } catch (x) { fail(x) } }
  const start = async u => { try { onOpen(await api('talk', { user: u.id })) } catch (x) { fail(x) } }
  return <section className="talk" aria-label={talk.name || 'New message'} onKeyDown={e => e.key === 'Escape' && onOpen(null)}><header><b>{talk.id?.startsWith('c-') && '# '}{talk.name || tr('New message')}</b><Btn icon="x" kind="ghost" aria-label="Close conversation" onClick={() => onOpen(null)} /></header>
    {error && <Problem text={error} retry={reload} />}
    {!talk.id ? <><input type="search" autoFocus aria-label="Colleague" placeholder="Search a colleague" value={q} onChange={e => setQ(e.target.value)} /><div className="talk-lines">{data?.filter(u => u.id !== user._id).map(u => <Item key={u.id} onClick={() => start(u)}>{u.name}</Item>)}</div></>
      : <><div className="talk-lines" role="log">{data?.map(l => <div key={l.id} className={l.own ? 'own' : ''}><small>{l.own ? tr('You') : l.by} · {stamp(l.at)}</small><p>{l.text}</p></div>)}{data && !data.length && <p className="muted">No messages yet. Write the first one.</p>}<span ref={end} /></div>
        <form onSubmit={send}><textarea autoFocus rows={2} aria-label="Message" placeholder="Write a message" maxLength={5000} value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) send(e) }} /><button className="btn primary" disabled={!text.trim()}>Send</button></form></>}</section>
}

// What is planned for me, by the kind of record it belongs to.
export function Activities() {
  const { me } = useApp(), open = (t, f) => go(`m/activity?f=${encodeURIComponent('My Activities|' + f)}&d=${encodeURIComponent(JSON.stringify({ docModel: t.model }))}`)
  return <Menu icon="bell" title={`Activities (${me.activities} open)`} badge={me.activities} align="right">{me.todo.map(t => <div className="todo" key={t.label}><Item onClick={() => open(t, 'Open')}><b>{t.label}</b></Item><div>{[['late', 'Overdue', 'Late'], ['today', 'Due Today', 'Today'], ['later', 'Upcoming', 'Future']].map(([k, f, l]) => <button key={k} type="button" className={`link ${t[k] ? k : ''}`} data-close="" disabled={!t[k]} onClick={() => open(t, f)}>{t[k]} {tr(l)}</button>)}</div></div>)}
    {me.todo.length ? <Item onClick={() => go('m/activity?f=' + encodeURIComponent('My Activities|Open'))}>All my activities</Item> : <Empty title="Nothing left to do">You have no open activities.</Empty>}</Menu>
}

// One company, several, or all of them. Nothing ticked means all.
export function Companies({ all, chosen, onPick }) {
  const names = all.filter(c => chosen.includes(c._id)).map(c => c.name), label = names.length ? names[0] + (names.length > 1 ? ` +${names.length - 1}` : '') : tr('All companies')
  return <span className="cos"><Menu label={<span>{label}</span>} title={`Company: ${names.join(', ') || label}`} kind="" align="right"><div className="scroll"><Item keep on={!chosen.length} onClick={() => onPick([])}>All companies</Item>{all.map(c => <Item key={c._id} keep on={chosen.includes(c._id)} onClick={() => onPick(chosen.includes(c._id) ? chosen.filter(x => x !== c._id) : [...chosen, c._id])}>{c.name}</Item>)}</div></Menu></span>
}

const KEYS = [['Open the search for pages and records', 'K'], ['Save a record', 'S'], ['Edit a record', 'A'], ['Discard a change', 'J'], ['Create a new record', 'C'], ['Go to the search of a list', 'Q'], ['List view', 'L'], ['Kanban view', 'K'], ['Previous record or page', 'P'], ['Next record or page', 'N'], ['Open a page of this section', '1 … 9']]
export const Shortcuts = ({ onClose }) => <Modal title="Shortcuts" onClose={onClose} foot={<Btn kind="primary" onClick={onClose}>Ok</Btn>}><table className="grid keys-table"><thead><tr><th>Description</th><th>Windows/Linux</th><th>Mac</th></tr></thead><tbody>{KEYS.map(([l, k], i) => <tr key={l}><td>{tr(l)}</td><td><kbd>{i ? 'Alt' : 'Ctrl'}</kbd> + <kbd>{k}</kbd></td><td><kbd>{i ? 'Option' : '⌘'}</kbd> + <kbd>{k}</kbd></td></tr>)}</tbody></table></Modal>
export const About = ({ mark, onClose }) => <Modal title="About" onClose={onClose}><div className="about">{mark}<h3>Portlane</h3><p>Version {version}</p><p className="muted">Freight for live events, from quote to final bill. Demo data only: emails and payments are simulated.</p></div></Modal>

export function Preferences({ onClose, onPassword }) {
  const { me, toast, fail, refresh } = useApp(), u = me.user, F = MODELS.user.fields, [v, set] = useState({ image: u.image, notify: u.notify || 'In the app', timezone: u.timezone, signature: u.signature, language: u.language }), [tab, setTab] = useState('Preferences'), [busy, setBusy] = useState(false), on = (k, x) => set(o => ({ ...o, [k]: x }))
  const save = async () => { setBusy(true); try { await api('me/profile', v); await refresh(); toast('Preferences saved'); onClose() } catch (e) { fail(e); setBusy(false) } }
  return <Modal title="Change my preferences" onClose={onClose} foot={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" aria-keyshortcuts="Alt+S" disabled={busy} onClick={save}>Save</Btn></>}><div className="who-am"><b>{u.name}</b><span>{u.email}</span></div><div className="tabs" role="tablist">{['Preferences', 'Account Security'].map(x => <button key={x} type="button" role="tab" aria-selected={tab === x} onClick={() => setTab(x)}>{tr(x)}</button>)}</div>
    {tab === 'Preferences' ? <div className="stack" role="tabpanel">{['image', 'notify'].map(k => <Field key={k} f={F[k]} rec={v} edit onChange={on} />)}
      <label>{tr('Language')}<select value={v.language?.id ?? ''} onChange={e => on('language', e.target.value ? { id: +e.target.value } : null)}><option value="">English</option>{me.languages.filter(l => l.name !== 'English').map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
      <label>{tr('Time Zone')}<input type="text" list="zones" placeholder="The time zone of this device" value={v.timezone || ''} onChange={e => on('timezone', e.target.value || null)} /></label><datalist id="zones">{Intl.supportedValuesOf('timeZone').map(z => <option key={z} value={z} />)}</datalist>
      <Field f={F.signature} rec={v} edit onChange={on} /><p className="muted">Your name and email are changed by an administrator.</p></div>
      : <div className="stack" role="tabpanel"><h3>{tr('Password Management')}</h3><p className="muted">Changing the password signs out your other devices.</p><div><Btn onClick={onPassword}>Change password</Btn></div></div>}</Modal>
}
