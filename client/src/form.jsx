import { useEffect, useRef, useState } from 'react'
import { LOCKED, MASTER_LIST, MODELS, NEXT, PRINT_IF, PRINT_MODES, canWrite, defaultsFor, fieldOf, statesFor, visible } from '../../shared/schema.js'
import { parseCsv, toCsv } from '../../shared/csv.js'
import { api, date, download, go, isNum, money, setGuard, show, useLoad } from './api.js'
import { lastList } from './list.jsx'
import { Btn, Field, Icon, Input, Item, Menu, Modal, Problem, Route, State, useApp } from './ui.jsx'

export function Form({ k, id, query = {}, dialog, onDone }) {
  const m = MODELS[k], app = useApp(), { user, toast, fail } = app, isNew = id === 'new'
  const { data, error, reload } = useLoad(() => (isNew ? prefill(m, query.d).then(doc => ({ doc, smart: [], writable: canWrite(user.role, k, user.rights) })) : api(`m/${k}/${id}`)), [k, id, query.d])
  const [draft, setDraft] = useState(null), [tab, setTab] = useState(''), [action, setAction] = useState(null), [busy, setBusy] = useState(false), [seen, bump] = useState(0), [secret, setSecret] = useState(null)
  const doc = data?.doc, edit = !!draft, rec = draft || doc
  useEffect(() => { setDraft(null); setTab('') }, [k, id]); useEffect(() => { if (data?.doc && (isNew || dialog) && data.writable) setDraft(data.doc) }, [data])
  useEffect(() => { const dirty = draft && draft !== doc; if (!dialog) setGuard(dirty ? () => true : null); return () => setGuard(null) }, [draft, doc])
  if (error) return <div className="page"><Problem text={error} retry={reload} /></div>
  if (!doc || (isNew && !draft && data.writable)) return <div className="loading" role="status">Loading</div>
  const set = (key, v) => setDraft(d => ({ ...d, [key]: v, ...(v && m.fields[key]?.opt === 'org' && m.fields[key + 'Address'] && v.id !== d[key]?.id ? { [key + 'Address']: null } : {}) }))
  const pickOrg = async (key, v) => { set(key, v); if (v?.id && m.fields[key]?.opt === 'org' && m.fields[key + 'Address']) try { const { doc: o } = await api(`m/org/${v.id}`); setDraft(d => (d?.[key]?.id === v.id ? { ...d, [key + 'Address']: [o.address, o.city, o.country?.name].filter(Boolean).join(', ') } : d)) } catch { /* the address can be typed */ } }
  const save = async () => {
    setBusy(true)
    try { if (MASTER_LIST[k] || k === 'uom') setTimeout(app.refresh, 500); if (isNew) { const d = await api('m/' + k, draft); setGuard(null); toast(`${m.one} created`); dialog ? onDone() : go(`m/${k}/${d._id}`, true) } else { const { state, fin, ...body } = draft; await api(`m/${k}/${id}`, body, 'PUT'); setGuard(null); toast('Saved'); if (dialog) return onDone(); setDraft(null); reload(); bump(x => x + 1) } return true } catch (e) { fail(e) } finally { setBusy(false) }
  }
  const after = r => { setAction(null); if (r.secret) setSecret(r.secret); toast(r.message); app.refresh(); reload(); bump(x => x + 1); if (r.open) go(r.open) }
  const run = async a => {
    if (edit && draft !== doc && !(await save())) return
    if (a.form || a.picker) return setAction(a)
    if (a.confirm && !confirm(a.confirm)) return
    setBusy(true); try { after(await api(`m/${k}/${id}/action/${a.key}`, {})) } catch (e) { fail(e) } finally { setBusy(false) }
  }
  const usable = isNew || !data.writable ? [] : m.actions.filter(a => (!a.states || a.states.includes(doc.state)) && (!a.showIf || visible(a.showIf, doc)) && (!a.hideIf || !visible(a.hideIf, doc))), head = usable.filter(a => !a.inline)
  const front = head.filter(a => !a.menu), more = head.filter(a => a.menu), locked = LOCKED[k]?.includes(doc.state)
  const buttons = keys => { const list = usable.filter(a => keys?.includes(a.key)); return list.length > 0 && <div className="inline-actions">{list.map(a => <Btn key={a.key} disabled={busy} onClick={() => run(a)}>{a.label}</Btn>)}</div> }
  const copy = async () => { try { const d = await api(`m/${k}/${id}/copy`, {}); toast('Copy created'); go(`m/${k}/${d._id}`) } catch (e) { fail(e) } }
  const del = async () => { if (!confirm(`Delete ${doc.display}? This cannot be undone.`)) return; try { await api(`m/${k}/${id}`, undefined, 'DELETE'); toast('Deleted'); dialog ? onDone() : go('m/' + k) } catch (e) { fail(e) } }
  const blocks = list => <Blocks {...{ m, rec, edit, buttons }} set={pickOrg} blocks={list} />, i = lastList.k === k ? lastList.ids.indexOf(+id) : -1
  const tabs = m.tabs.filter(x => visible(x.cond, rec)), t = tabs.find(x => x.title === tab) || tabs[0], needs = t?.needs?.filter(n => !rec[n])
  const body = <>
    {m.route && !isNew && (doc.originPort || doc.origin) && <Route d={doc} big />}
    {!isNew && !dialog && FLOW.includes(k) && <Flow k={k} id={id} seen={seen} />}
    {m.states && !isNew && <Steps states={statesFor(m, doc)} now={doc.state} />}
    {!isNew && m.smart.length > 0 && <div className="smart">{(() => { let n = -1; return m.smart.map(s => { const x = s.model ? data.smart[++n] : null; if (s.rel) return doc[s.rel] && <a key={s.label} href={`#/m/${m.fields[s.rel].opt}/${doc[s.rel].id}`}><Icon n={s.icon} /><span>{s.label}<b>{doc[s.rel].name}</b></span></a>; if (s.report) return <a key={s.label} href={`#/r/${s.report}?${new URLSearchParams({ [s.by]: doc._id, name: doc.display, ...s.query })}`}><Icon n={s.icon} /><span>{s.label}<b>Report</b></span></a>; return <a key={s.label} className={x.count ? '' : 'zero'} href={`#/m/${s.model}?d=${encodeURIComponent(JSON.stringify({ [s.by + '.id']: doc._id, ...s.where }))}`}><Icon n={s.icon} /><span>{s.label}<b>{s.sum ? `${money(x.sum)} (${x.count})` : x.count}</b></span></a> }) })()}</div>}
    {blocks(m.head)}
    {k === 'quote' && <div className="totals">{[['Revenue', 'revenue'], ['Cost', 'cost'], ['Profit', 'profit']].map(([l, f]) => <div key={f}><span>{l}</span><b>{money((edit ? quoteTotals(rec) : doc.totals)?.[f])}</b></div>)}<div><span>Margin</span><b>{((edit ? quoteTotals(rec) : doc.totals)?.margin ?? 0).toFixed(1)}%</b></div></div>}
    {tabs.length > 0 && <div className="tabs-card"><div className="tabs" role="tablist">{tabs.map(x => <button key={x.title} role="tab" aria-selected={x === t} onClick={() => setTab(x.title)}>{x.title}</button>)}</div><div role="tabpanel">{needs?.length ? <p className="hint">Set {needs.map(n => m.fields[n].label).join(', ')} first. The columns here depend on them.</p> : blocks(t.blocks)}</div></div>}
    {m.fin && !isNew && <Summary f={doc.fin} />}
    {action && <ActionDialog k={k} doc={doc} action={action} onClose={() => setAction(null)} onDone={after} />}
    {secret && <Modal title="Copy this now" onClose={() => setSecret(null)} foot={<><Btn onClick={() => navigator.clipboard.writeText(secret).then(() => toast('Copied'), () => toast('Select the text and copy it by hand', 'bad'))}>Copy</Btn><Btn kind="primary" onClick={() => setSecret(null)}>I have saved it</Btn></>}><p>It is shown only once. Keep it in a safe place.</p><code className="secret">{secret}</code></Modal>}
  </>
  const tools = edit ? <><Btn kind="primary" disabled={busy} onClick={save}>{busy ? 'Saving' : 'Save'}</Btn><Btn disabled={busy} onClick={() => { setGuard(null); isNew ? (dialog ? onDone() : history.back()) : dialog ? onDone() : setDraft(null) }}>Discard</Btn></> : null
  if (dialog) return <form onSubmit={e => { e.preventDefault(); save() }}>{body}<div className="dialog-foot">{!isNew && data.writable && <Btn kind="danger" onClick={del}>Delete</Btn>}<span className="grow" />{tools}</div></form>
  return <div className="page form-page">
    <div className="form-head"><div><a className="back" href={`#/m/${k}`}><Icon n="left" size={14} />{m.label}</a><h1>{isNew ? `New ${m.one.toLowerCase()}` : doc.display}</h1>{!isNew && <State s={doc.state} />}</div>
      <div className="tools">{tools || <>{front.map(a => <Btn key={a.key} kind={a.primary ? 'primary' : ''} disabled={busy} onClick={() => run(a)}>{a.label}</Btn>)}{data.writable && !locked && <Btn icon="edit" onClick={() => setDraft(doc)}>Edit</Btn>}{m.print && <Menu label="Print" icon="print" align="right">{m.print.filter(p => (p !== 'Tax Invoice' || doc.invoiced) && (!PRINT_MODES[p] || PRINT_MODES[p].split(',').includes(doc.transportMode)) && visible(PRINT_IF[p], doc) && (p !== 'Dangerous Goods Declaration' || doc.isHaz || doc.dangerous?.length)).map(p => <Item key={p} onClick={() => open(`#/print/${k}/${id}?doc=${encodeURIComponent(p)}`, '_blank', 'noopener')}>{p}</Item>)}</Menu>}{data.writable && <Menu label="Action" align="right">{more.map(a => <Item key={a.key} onClick={() => run(a)}>{a.label}</Item>)}{!m.noCreate && k !== 'user' && <Item onClick={copy}>Duplicate</Item>}<Item onClick={del}>Delete</Item></Menu>}{i >= 0 && <div className="pager"><span>{i + 1} of {lastList.ids.length}</span><Btn icon="left" kind="ghost" aria-label="Previous record" disabled={!i} onClick={() => go(`m/${k}/${lastList.ids[i - 1]}`)} /><Btn icon="right" kind="ghost" aria-label="Next record" disabled={i + 1 >= lastList.ids.length} onClick={() => go(`m/${k}/${lastList.ids[i + 1]}`)} /></div>}</>}</div></div>
    <div className={isNew || m.noChat ? '' : 'with-chat'}><div className="main-col">{body}</div>{!isNew && !m.noChat && <Chatter k={k} id={id} seen={seen} writable={data.writable} />}</div>
  </div>
}
async function prefill(m, d) { // a new record opened from a filtered list starts linked to that parent
  const doc = defaultsFor(m); let dom = {}; try { dom = JSON.parse(d || '{}') } catch { /* ignore a damaged link */ }
  await Promise.all(Object.entries(dom).map(async ([key, v]) => { const f = m.fields[key.replace('.id', '')]; if (!f || v === null) return; if (f.type === 'rel') { const p = (await api(`m/${f.opt}/${v}`)).doc; doc[f.key] = { id: p._id, name: p.display }; if (m.key === 'charge' && dom.kind === 'revenue' && p.customer) doc.partner = p.customer } else doc[f.key] = f.type === 'tags' ? [v] : v }))
  if (m.key === 'charge') Object.assign(doc, { units: 1, exRate: 1 }); if (m.key === 'quote') Object.assign(doc, { quoteFor: 'Shipment', shipmentCount: 'Single', exRate: 1 }); if (m.key === 'bill') doc.chargeFrom ??= doc.job ? 'Service Job' : doc.master ? 'Master' : 'House'
  if (m.key === 'house' || m.key === 'master') doc.autoWeight = true
  return doc
}
const FLOW = ['lead', 'opportunity', 'rateRequest', 'quote', 'house', 'job', 'master', 'proforma', 'bill', 'payment']
// Every document of the same piece of work, from lead to payment, one click away.
function Flow({ k, id, seen }) {
  const { data } = useLoad(() => api(`flow/${k}/${id}`), [k, id, seen]); if (!data) return <div className="flow" />
  return <nav className="flow" aria-label="Process" ref={el => { const h = el?.querySelector('.here'); if (h && !el.dataset.set) { el.dataset.set = 1; el.scrollLeft = h.offsetLeft - el.offsetLeft - 130 } }}>{data.steps.map(s => <div key={s.kind} className={s.here ? 'here' : s.docs.length ? 'done' : ''}><span>{s.label}</span>{s.docs.length === 0 ? <em>Not yet</em> : s.docs.length === 1 ? <a href={'#/' + s.docs[0].open} aria-current={s.docs[0].here ? 'page' : undefined}>{s.docs[0].name}<small>{s.docs[0].state}</small></a> : <Menu label={`${s.docs.length} documents`} kind="ghost">{s.docs.map(d => <Item key={d.id} onClick={() => go(d.open)}>{d.name} · {d.state}</Item>)}</Menu>}</div>)}{data.links?.map(l => <a key={l.url} className="btn" href={l.url} target="_blank" rel="noopener noreferrer">{l.label}</a>)}</nav>
}
const n0 = v => +v || 0
const quoteTotals = q => { const on = (q.charges || []).filter(c => c.include !== false), s = f => on.reduce((a, c) => a + n0(c.units) * n0(c[f]), 0), revenue = s('sell'), cost = s('buy'); return { revenue, cost, profit: revenue - cost, margin: revenue ? (revenue - cost) / revenue * 100 : 0 } }

function Steps({ states, now }) {
  const at = states.indexOf(now), ref = useRef()
  useEffect(() => { const el = ref.current.children[at]; if (el) ref.current.scrollLeft = el.offsetLeft - 80 }, [now])
  return <ol className="steps" ref={ref} aria-label="Status">{states.map((s, i) => <li key={s} className={i === at ? 'now' : i < at ? 'past' : ''} aria-current={i === at ? 'step' : undefined}>{s}</li>)}</ol>
}
const Summary = ({ f = {} }) => { const r = f.actRev || 0, c = f.actCost || 0, er = f.estRev || 0, ec = f.estCost || 0, pct = (a, b) => (b ? `${(a / b * 100).toFixed(1)}%` : '—'); return <section className="block"><h2>Revenue summary</h2><table className="grid plain"><thead><tr><th /><th className="num">Expected</th><th className="num">Invoiced / billed</th><th className="num">Paid</th><th className="num">Due</th></tr></thead><tbody><tr><td>Customer invoices</td><td className="num">{money(er)}</td><td className="num">{money(r)}</td><td className="num">{money(f.paidRev)}</td><td className="num">{money(f.dueRev)}</td></tr><tr><td>Vendor bills</td><td className="num">{money(ec)}</td><td className="num">{money(c)}</td><td className="num">{money(f.paidCost)}</td><td className="num">{money(f.dueCost)}</td></tr><tr className="sum"><td>Margin</td><td className="num">{money(er - ec)} <small>{pct(er - ec, er)}</small></td><td className="num">{money(r - c)} <small>{pct(r - c, r)}</small></td><td className="num">{money(f.recMargin)} <small>{pct(f.recMargin || 0, f.paidRev)}</small></td><td /></tr></tbody></table></section> }

function Blocks({ m, rec, edit, set, blocks, buttons }) {
  const out = []; let run = []
  const flush = () => { if (!run.length) return; const cols = [[], []], h = [0, 0]; for (const b of run) { const i = h[0] <= h[1] ? 0 : 1; cols[i].push(b); h[i] += 2 + b.fields.filter(f => visible(f.cond, rec)).length } out.push(<div className="cols" key={out.length}>{cols.filter(c => c.length).map((c, i) => <div key={i}>{c.map((b, j) => <section className="block" key={b.title + j}>{b.title && <h2>{b.title}</h2>}{b.fields.map(f => <Field key={f.key} {...{ f, rec, edit }} locked={m.readonly.includes(f.key)} onChange={set} />)}</section>)}</div>)}</div>); run = [] }
  for (const b of blocks) { if (b.cond && !visible(b.cond, rec)) continue; if (b.fields) run.push(b); else { flush(); out.push(b.buttons ? <div key={out.length}>{buttons(b.buttons)}</div> : <Lines key={b.lines.key} l={b.lines} rows={rec[b.lines.key] || []} edit={edit && (!b.lines.fixed || b.lines.key === 'vendorRates')} set={v => set(b.lines.key, v)} buttons={buttons} />) } }
  flush(); return out
}
const auto = (c, r) => (c.key === 'amount' && 'sell' in r ? n0(r.units) * n0(r.sell) : c.key === 'amount' && 'buy' in r ? Math.max(n0(r.units) * n0(r.buy), n0(r.minAmount)) : c.key === 'subtotal' ? n0(r.qty ?? 1) * n0(r.price) * (n0(r.exRate) || 1) * (1 - n0(r.disc) / 100) : null)
function Lines({ l, rows, edit, set, buttons }) {
  const [extra, setExtra] = useState(false), { toast } = useApp(), cols = l.hide && !extra ? l.cols.slice(0, l.hide) : l.cols, file = useRef()
  const change = (i, key, v) => set(rows.map((r, j) => (j === i ? { ...r, [key]: v } : r))), derived = c => ['amount', 'subtotal'].includes(c.key), only = l.fixed ? ['selected'] : null
  const simple = l.cols.filter(c => c.type !== 'rel' && !derived(c))
  const upload = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; const [head = [], ...body] = parseCsv(await f.text()), keys = head.map(h => simple.find(c => c.label.toLowerCase() === h.toLowerCase())); if (!keys.some(Boolean)) return toast('No column matches this table. Download the template to see the names.', 'bad'); set([...rows, ...body.map(r => Object.fromEntries(keys.map((c, i) => [c?.key, c?.type === 'bool' ? /^(yes|true|1)$/i.test(r[i]) : isNum(c) ? n0(r[i]) : r[i]]).filter(([key, v]) => key && v !== '')))]); toast(`${body.length} lines added. Save to keep them.`) }
  return <section className="block lines"><div className="lines-head"><h2>{l.label}</h2>{buttons(l.buttons)}<span className="grow" />{l.hide && l.cols.length > l.hide && <Btn kind="ghost" onClick={() => setExtra(!extra)}>{extra ? 'Fewer columns' : 'More columns'}</Btn>}{l.csv && <Btn kind="ghost" onClick={() => download(`${l.label}.csv`, toCsv([simple.map(c => c.label), ...rows.map(r => simple.map(c => r[c.key] ?? ''))]))}>Download CSV</Btn>}{l.csv && edit && <><Btn kind="ghost" onClick={() => file.current.click()}>Upload CSV</Btn><input ref={file} hidden type="file" accept=".csv,text/csv" onChange={upload} /></>}</div>
    <div className={`table-wrap ${edit ? 'editing' : ''}`}><table className="grid plain"><thead><tr>{cols.map(c => <th key={c.key} className={isNum(c) ? 'num' : ''}>{c.label}</th>)}{edit && !l.fixed && <th className="tight" />}</tr></thead><tbody>{rows.map((r, i) => <tr key={i}>{cols.map(c => <td key={c.key} className={`${isNum(c) ? 'num' : ''} t-${c.type}`}>{edit && !derived(c) && (!only || only.includes(c.key)) ? <Input bare f={c} value={c.type === 'bool' && c.key === 'include' ? r[c.key] !== false : r[c.key]} onChange={v => change(i, c.key, v)} /> : c.type === 'rel' && r[c.key] ? <a href={`#/m/${c.opt}/${r[c.key].id}`}>{r[c.key].name}</a> : show(c, derived(c) && edit ? auto(c, r) ?? r[c.key] : r[c.key])}</td>)}{edit && !l.fixed && <td className="tight"><Btn icon="trash" kind="ghost" aria-label={`Delete line ${i + 1}`} onClick={() => set(rows.filter((_, j) => j !== i))} /></td>}</tr>)}{!rows.length && <tr><td className="muted" colSpan={cols.length + 1}>No lines</td></tr>}</tbody></table></div>
    {edit && !l.fixed && <Btn kind="ghost" icon="plus" onClick={() => set([...rows, l.key === 'charges' ? { include: true, units: 1 } : l.key === 'lines' ? { qty: 1, exRate: 1 } : {}])}>Add a line</Btn>}</section>
}

export function ActionDialog({ k, doc, action, preset, onClose, onDone }) {
  const m = MODELS[k], { fail } = useApp(), [v, set] = useState(preset || {}), [busy, setBusy] = useState(false)
  const states = k === 'quote' ? ['Draft', 'Expired', 'Cancelled'] : statesFor(m, doc).filter(s => s !== doc.state)
  const steps = action.key === 'changeStatus' && NEXT[k]?.[doc.state]?.filter(s => states.includes(s)), rest = steps && states.filter(s => !steps.includes(s))
  const go_ = async body => { setBusy(true); try { onDone(await api(`m/${k}/${doc._id}/action/${action.key}`, body)) } catch (e) { fail(e); setBusy(false) } }
  if (action.picker) return <HousePicker {...{ doc, busy, onClose }} label={action.label} run={ids => go_({ ids })} />
  return <Modal title={`${action.label} · ${doc.display}`} onClose={onClose} foot={<><Btn onClick={onClose}>Keep as is</Btn><Btn kind="primary" disabled={busy} onClick={() => go_(v)}>{action.label}</Btn></>}><form className="stack" onSubmit={e => { e.preventDefault(); go_(v) }}>{action.form.filter(f => visible(f.cond, doc)).map(f => <Field key={f.key} f={f.key === 'amount' ? { ...f, label: action.key === 'payment' ? `Amount (blank = ${money(doc.due)})` : 'Amount incl. tax (blank = all that is left)' } : f} rec={v} edit states={steps ? { 'Next step': steps, 'Skip steps (needs a reason and the extra right)': rest } : states} onChange={(key, x) => set(o => ({ ...o, [key]: x }))} />)}</form></Modal>
}
function HousePicker({ doc, label, busy, run, onClose }) {
  const [q, setQ] = useState(''), [on, set] = useState(null), { data, error } = useLoad(async () => { const [mine, free] = await Promise.all([api('m/house/search', { domain: { 'master.id': doc._id }, limit: 200 }), api('m/house/search', { q, domain: { 'master.id': null }, named: ['Open House'], limit: 60 })]); set(s => s ?? new Set(mine.rows.map(d => d._id))); return [...mine.rows, ...free.rows] }, [q])
  const flip = id => set(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  return <Modal wide title={`${label} · ${doc.display}`} onClose={onClose} foot={<><Btn onClick={onClose}>Keep as is</Btn><Btn kind="primary" disabled={busy || !on} onClick={() => run([...on])}>Attach {on?.size || 0} houses</Btn></>}><input type="search" aria-label="Search houses" placeholder="Search open houses without a master" value={q} onChange={e => setQ(e.target.value)} />{error && <Problem text={error} />}<div className="table-wrap"><table className="grid"><thead><tr><th className="tight" /><th>House</th><th>Customer</th><th>Route</th><th>Status</th></tr></thead><tbody>{data?.map(d => <tr key={d._id} onClick={() => flip(d._id)}><td><input type="checkbox" aria-label={`Attach ${d.ref}`} checked={!!on?.has(d._id)} onChange={() => flip(d._id)} onClick={e => e.stopPropagation()} /></td><td><b className="ref">{d.ref}</b></td><td>{d.customer?.name}</td><td><Route d={d} /></td><td><State s={d.state} /></td></tr>)}</tbody></table></div></Modal>
}

function Chatter({ k, id, seen, writable }) {
  const { user, toast, fail, refresh } = useApp(), { data, reload, error } = useLoad(() => api(`on/${k}/${id}`), [k, id, seen]), [mode, setMode] = useState(null), [text, setText] = useState(''), [act, setAct] = useState({ type: 'To Do', assignedTo: { id: user._id, name: user.name } }), file = useRef()
  const post = async (path, body, msg) => { try { await api(`on/${k}/${id}/${path}`, body); setMode(null); setText(''); if (msg) toast(msg); refresh(); reload() } catch (e) { fail(e) } }
  const done = async a => { try { await api(`m/activity/${a._id}/action/done`, {}); toast('Activity done'); refresh(); reload() } catch (e) { fail(e) } }
  const attach = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; if (f.size > 10 * 2 ** 20) return toast('That file is too large. The limit is 10 MB.', 'bad'); await post(`files?name=${encodeURIComponent(f.name)}`, f, `${f.name} attached`) }
  const FA = MODELS.activity.fields, shared = ['house', 'job'].includes(k)
  return <aside className="chatter" aria-label="Messages and history"><div className="chat-tabs"><Btn icon="chat" aria-pressed={mode === 'message'} onClick={() => setMode(mode === 'message' ? null : 'message')}>Message</Btn><Btn icon="edit" aria-pressed={mode === 'note'} onClick={() => setMode(mode === 'note' ? null : 'note')}>Note</Btn><Btn icon="bell" aria-pressed={mode === 'activity'} onClick={() => setMode(mode === 'activity' ? null : 'activity')}>Activity</Btn>{shared && <Btn icon="user" aria-pressed={mode === 'portal'} onClick={() => setMode(mode === 'portal' ? null : 'portal')}>Customer</Btn>}{writable && <Btn icon="clip" aria-label="Attach a file" title="Attach a file" onClick={() => file.current.click()} />}<input ref={file} hidden type="file" onChange={attach} /></div>
    {['message', 'note', 'portal'].includes(mode) && <div className="compose"><textarea autoFocus rows={3} aria-label={mode} placeholder={mode === 'note' ? 'Log an internal note' : mode === 'portal' ? 'The customer reads this in the portal' : 'Write to the followers of this record'} value={text} onChange={e => setText(e.target.value)} /><Btn kind="primary" disabled={!text.trim()} onClick={() => post('post', { type: mode, text }, mode === 'note' ? 'Note logged' : 'Message sent')}>{mode === 'note' ? 'Log note' : 'Send message'}</Btn></div>}
    {mode === 'activity' && <div className="compose">{['name', 'type', 'assignedTo', 'dueDate', 'notes'].map(x => <Field key={x} f={FA[x]} rec={act} edit onChange={(key, v) => setAct({ ...act, [key]: v })} />)}<Btn kind="primary" onClick={() => post('activity', act, 'Activity scheduled')}>Schedule activity</Btn></div>}
    {error && <Problem text={error} retry={reload} />}
    {data?.activities.length > 0 && <div className="chat-block"><h3>Planned</h3>{data.activities.map(a => <div className="planned" key={a._id}><div><b>{a.name}</b><span>{a.type} · {a.assignedTo?.name}{a.dueDate && ` · due ${date(a.dueDate)}`}</span></div><Btn onClick={() => done(a)}>Done</Btn></div>)}</div>}
    {data?.files.length > 0 && <div className="chat-block"><h3>Files</h3>{data.files.map(f => <div className="planned" key={f._id}><div><a href={`/api/files/${f._id}`}>{f.name}</a><span>{Math.ceil(f.size / 1024)} KB · {f.user}</span></div>{writable && shared && <Btn kind="ghost" aria-pressed={!!f.public} title="Customers see shared files in the portal" onClick={async () => { try { await api(`files/${f._id}/public`, {}); reload() } catch (e) { fail(e) } }}>{f.public ? 'Shared' : 'Share'}</Btn>}{writable && <Btn icon="trash" kind="ghost" aria-label={`Delete ${f.name}`} onClick={async () => { if (confirm(`Delete ${f.name}?`)) try { await api(`files/${f._id}`, undefined, 'DELETE'); reload() } catch (e) { fail(e) } }} />}</div>)}</div>}
    {data && <div className="followers"><span title={data.followers.join(', ')}>{data.followers.length} follower{data.followers.length === 1 ? '' : 's'}</span><Btn kind="ghost" onClick={() => post('follow', {})}>{data.followers.includes(user.name) ? 'Unfollow' : 'Follow'}</Btn></div>}
    <ol className="log">{data?.chatter.map(c => <li key={c._id} className={c.type}><div><b>{c.user}</b><time dateTime={c.at}>{new Date(c.at).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</time></div><p>{c.text}</p>{c.changes?.length > 0 && <ul>{c.changes.map((x, i) => <li key={i}>{x.label}: <s>{String(x.from) || 'empty'}</s> {String(x.to) || 'empty'}</li>)}</ul>}</li>)}</ol></aside>
}
