import { useEffect, useMemo, useState } from 'react'
import { LISTS, MODELS, NEXT, SYSTEM, can, fieldOf, listLabel, systemFields } from '../../shared/schema.js'
import { parseCsv, toCsv } from '../../shared/csv.js'
import { api, compact, date, download, go, isNum, money, ranges, show, store, t as tr, today, useLoad, valueAt } from './api.js'
import { Chips, DashCrumb, fromDash } from './board.jsx'
import { Condition, OPS, asValue, isDate } from './filters.jsx'
import { ActionDialog, Form } from './form.jsx'
import { Btn, Empty, Field, Icon, Input, Item, Menu, Modal, Problem, Route, State, useApp } from './ui.jsx'

export const lastList = { k: null, ids: [] } // lets the form step to the previous and next record

export function List({ k, query }) {
  const m = MODELS[k], { user, me, company, toast, fail } = useApp(), PAGE = Math.min(200, Math.max(10, +me.settings?.pageSize || 40)), fav = store.get('fav.' + k, []), home = fav.find(f => f.home), linked = !!(query.d || query.on || query.f || query.dash)
  const [dash, setDash] = useState(() => fromDash(query)) // the dashboard row this list belongs to, with the search of that dashboard
  const [q, setQ] = useState(''), [typed, setTyped] = useState('')
  const [named, setNamed] = useState(() => (query.f ? [query.f] : linked ? [] : home?.named ?? m.defaultFilters ?? []))
  const [custom, setCustom] = useState(() => (query.on ? [{ field: query.on, op: 'gte', value: query.from }, { field: query.on, op: 'lte', value: query.to }] : linked ? [] : home?.custom ?? []))
  const [groupBy, setGroupBy] = useState(() => (linked ? '' : home?.groupBy ?? m.defaultGroup ?? '')), [sort, setSort] = useState(null), [page, setPage] = useState(0)
  const [view, setView] = useState(() => (linked ? 'list' : store.get('view.' + k, m.views[0]))), [cols, setCols] = useState(() => store.get('cols.' + k, m.columns)), [picked, setPicked] = useState(new Set()), [dialog, setDialog] = useState(null)
  const domain = useMemo(() => { try { return JSON.parse(query.d || '{}') } catch { return {} } }, [query.d])
  useEffect(() => { const t = setTimeout(() => { setQ(typed); setPage(0) }, 250); return () => clearTimeout(t) }, [typed])
  const opt = { q, named, custom, domain, company, sort, ...(dash && { dash: { name: dash.name, card: dash.card, key: dash.key, s: dash.s, chips: dash.chips } }) }, kanbanKey = m.kanbanBy || (m.states ? 'state' : m.groupBy[0]), by = view === 'kanban' ? groupBy || kanbanKey : view === 'list' ? groupBy : ''
  const shape = view + by, { data: got, loading, error, reload } = useLoad(async () => ({ shape, ...(['calendar', 'activity'].includes(view) ? { rows: [], total: null } : await api(`m/${k}/search`, { ...opt, groupBy: by, skip: page * PAGE, limit: PAGE })) }), [k, view, by, page, JSON.stringify(opt)])
  const data = got?.shape === shape ? got : null // rows fetched for another view or grouping do not fit this one
  const rows = data?.rows || data?.groups?.flatMap(g => g.rows) || [], write = can(user, k), creatable = can(user, k, 'create') && !m.noCreate && (!dash || dash.chart)
  const open = d => { lastList.k = k; lastList.ids = [...new Set(rows.map(r => r._id))]; m.editable ? setDialog({ edit: d._id }) : go(`m/${k}/${d._id}${dash ? '?dash=' + encodeURIComponent(JSON.stringify(dash)) : ''}`) }
  const setSearch = s => { setPage(0); setDash({ ...dash, chips: s }) }, shown = dash?.chips || dash?.s, theirs = shown?.named || []
  const flip = n => { if (theirs.includes(n)) return setSearch({ ...shown, named: theirs.filter(x => x !== n) }); setPage(0); setNamed(x => (x.includes(n) ? x.filter(y => y !== n) : [...x, n])) }, addCustom = (...c) => { setPage(0); setCustom(x => [...x.filter(y => !c.some(z => z.field === y.field && z.op === y.op)), ...c]) }
  // Typing searches everywhere at once; choosing a line, or Enter, searches in one field.
  const [ask, setAsk] = useState(false), [at, setAt] = useState(0), asking = !!(m.find && ask && typed.trim()), findIn = f => { addCustom({ field: f, op: 'has', value: typed.trim() }); setTyped(''); setQ(''); setAt(0) }
  const findKey = e => { if (e.key === 'Escape') setTyped(''); if (!asking) return; const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (step) { e.preventDefault(); setAt((at + step + m.find.length) % m.find.length) } if (e.key === 'Enter') { e.preventDefault(); findIn(m.find[at]) } }
  const pickView = v => { store.set('view.' + k, v); setView(v); setPage(0) }
  const setFav = list => { store.set('fav.' + k, list); toast('Favourites updated') }
  const exportCsv = async all => { try { const r = all ? (await api(`m/${k}/search`, { ...opt, limit: 5000 })).rows : rows.filter(r => picked.has(r._id)); const fs = cols.map(c => fieldOf(m, c)); download(`${m.label}.csv`, toCsv([fs.map(f => f.label), ...r.map(d => cols.map((c, i) => { const v = valueAt(d, c); return isNum(fs[i]) ? v ?? '' : show(fs[i], v) }))])); toast(`${r.length} rows exported`) } catch (e) { fail(e) } }
  const done = msg => { setDialog(null); setPicked(new Set()); if (msg) toast(msg); reload() }
  const report = r => { r.errors.length ? toast(`${r.done} done, ${r.errors.length} failed: ${r.errors[0]}`, 'bad') : toast(`${r.done} records updated`); done() }
  const newQuery = Object.keys(domain).length ? '?d=' + encodeURIComponent(query.d) : '', create = () => (m.editable ? setDialog({ edit: 'new' }) : go(`m/${k}/new${newQuery}`))
  const parent = ['house', 'master', 'job'].find(p => domain[p + '.id'])
  const chargeAction = async key => { try { toast((await api('m/charge/list-action', { key, by: parent, id: domain[parent + '.id'], kind: domain.kind })).message); reload() } catch (e) { fail(e) } }
  const label = f => (f.key.includes('.') ? f.label : f.label)
  return <div className="page">{dash && <DashCrumb at={dash} />}
    <div className="bar">
      <div className="bar-left">{creatable && <Btn kind="primary" icon="plus" onClick={create}>Create</Btn>}{write && m.listActions && parent && domain.kind && <><Btn onClick={() => chargeAction('fetchTariff')}>Fetch Tariff</Btn><Btn onClick={() => chargeAction('fetchFromQuote')}>Fetch From Quote</Btn></>}
        {creatable && <Btn icon="etl" onClick={() => setDialog({ import: true })}>{m.importable ? 'Import Schedules' : 'Import'}</Btn>}{creatable && m.upload && <Btn icon="clip" onClick={() => setDialog({ upload: true })}>{m.upload.label}</Btn>}<Btn icon="open" onClick={() => exportCsv(true)}>Export</Btn>
        {parent && <a className="btn ghost" href={`#/m/${parent}/${domain[parent + '.id']}`}>Back to {MODELS[parent].label.toLowerCase()}</a>}</div>
      <div className="searchbox"><Icon n="search" size={16} />
        {Object.entries(domain).map(([key, v]) => <span className="chip" key={key}>{label(fieldOf(m, key.replace('.id', '')))}: {key.endsWith('.id') ? rows[0] && valueAt(rows[0], key.replace('.id', '.name')) || '…' : v === null ? 'Not set' : listLabel(fieldOf(m, key)?.opt, v)}<button aria-label="Remove filter" onClick={() => go('m/' + k)}>×</button></span>)}
        {shown && !dash.chart && <Chips name={dash.name} s={shown} set={setSearch} />}
        {named.map(n => <span className="chip" key={n}>{n}<button aria-label={`Remove ${n}`} onClick={() => flip(n)}>×</button></span>)}
        {custom.map((c, i) => <span className="chip" key={i}>{fieldOf(m, c.field).label} {OPS(fieldOf(m, c.field)).find(o => o[0] === c.op)?.[1]} {isDate(fieldOf(m, c.field)) ? date(c.value) : String(c.value ?? '')}<button aria-label="Remove filter" onClick={() => setCustom(x => x.filter((_, j) => j !== i))}>×</button></span>)}
        {groupBy && <span className="chip group">By {fieldOf(m, groupBy).label}<button aria-label="Remove grouping" onClick={() => setGroupBy('')}>×</button></span>}
        <input type="search" aria-label={`Search ${m.label}`} placeholder={`Search ${m.label.toLowerCase()}`} value={typed} onChange={e => setTyped(e.target.value)} {...(m.find && { role: 'combobox', 'aria-expanded': asking, 'aria-controls': 'find-in', 'aria-activedescendant': asking ? `find-${at}` : undefined, onFocus: () => setAsk(true), onBlur: () => setAsk(false), onKeyDown: findKey })} />
        {asking && <ul className="pop finds" id="find-in" role="listbox">{m.find.map((f, i) => <li key={f} id={`find-${i}`} role="option" aria-selected={i === at} onPointerDown={e => e.preventDefault()} onMouseEnter={() => setAt(i)} onClick={() => findIn(f)}>{tr('Search')} <b>{tr(fieldOf(m, f).label)}</b> {tr('for')}: <em>{typed.trim()}</em></li>)}</ul>}</div>
      <div className="bar-right">
        <Menu label="Filters" icon="filter"><FilterMenu {...{ m, named: [...named, ...theirs], flip, addCustom }} /></Menu>
        <Menu label="Group by" icon="group">{[...new Set([...m.groupBy, ...m.dateFilters])].map(g => <Item key={g} on={groupBy === g} onClick={() => { setPage(0); setGroupBy(groupBy === g ? '' : g) }}>{fieldOf(m, g).label}</Item>)}<div className="sub"><label>Any other field<select value="" onChange={e => { setPage(0); setGroupBy(e.target.value) }}><option value="">Choose</option>{Object.values(m.fields).filter(f => ['sel', 'rel', 'bool', 'radio', 'tags', 'date', 'text'].includes(f.type)).map(f => <option key={f.key} value={f.key}>{f.label}</option>)}</select></label></div></Menu>
        <Menu label="Favourites" icon="star" align="right">{fav.map(f => <div className="row" key={f.name}><Item on={!!f.home} onClick={() => { setNamed(f.named); setCustom(f.custom); setGroupBy(f.groupBy); setPage(0) }}>{f.name}</Item><Btn icon="trash" kind="ghost" aria-label={`Delete ${f.name}`} onClick={() => setFav(fav.filter(x => x !== f))} /></div>)}
          <form className="sub" onSubmit={e => { e.preventDefault(); const d = new FormData(e.target), name = d.get('name').trim(); if (name) setFav([...fav.filter(f => f.name !== name).map(f => (d.get('home') ? { ...f, home: false } : f)), { name, home: !!d.get('home'), named, custom, groupBy }]) }}><label>Save current search<input name="name" required placeholder="Name" /></label><label className="inline"><input type="checkbox" name="home" />Use when I open this list</label><button className="btn" data-close="">Save</button></form></Menu>
        <div className="seg" role="group" aria-label="View">{m.views.map(v => <button key={v} aria-pressed={view === v} title={v} aria-label={`${v} view`} onClick={() => pickView(v)}><Icon n={{ list: 'list', kanban: 'kanban', calendar: 'cal', activity: 'bell' }[v]} size={16} /></button>)}</div>
        {data?.rows && data.total !== null && <div className="pager"><span>{data.total ? page * PAGE + 1 : 0}–{Math.min(data.total, (page + 1) * PAGE)} of {data.total}</span><Btn icon="left" kind="ghost" aria-label="Previous page" disabled={!page} onClick={() => setPage(page - 1)} /><Btn icon="right" kind="ghost" aria-label="Next page" disabled={(page + 1) * PAGE >= data.total} onClick={() => setPage(page + 1)} /></div>}
      </div>
    </div>
    {picked.size > 0 && <div className="picked"><b>{picked.size} selected</b><Btn onClick={() => exportCsv(false)}>Export selected</Btn>{write && <><Btn onClick={() => setDialog({ bulk: true })}>Update a field</Btn></>}{can(user, k, 'delete') && <><Btn kind="danger" onClick={async () => { if (confirm(`Delete ${picked.size} records? This cannot be undone.`)) try { const r = await api(`m/${k}/delete`, { ids: [...picked] }); r.errors.length ? toast(`${r.done} deleted, ${r.errors.length} kept: ${r.errors[0]}`, 'bad') : toast(`${r.done} deleted`); done() } catch (e) { fail(e) } }}>Delete</Btn></>}<Btn kind="ghost" onClick={() => setPicked(new Set())}>Clear</Btn></div>}
    {error ? <Problem text={error} retry={reload} /> : view === 'calendar' ? <Calendar {...{ m, k, opt, open }} /> : view === 'activity' ? <Activities k={k} /> : !data ? <div className="loading" role="status">Loading</div> :
      <div className={loading ? 'busy' : ''}>{!rows.length ? <Empty title={q || named.length || custom.length ? 'Nothing matches these filters' : `No ${m.label.toLowerCase()} yet`}>{named.length || custom.length ? 'Remove a filter above to see more.' : creatable ? 'Use Create to add the first one.' : ''}</Empty> : view === 'kanban' ? <Kanban {...{ m, k, by, data, open, write, setDialog, done, fail }} /> : <Table {...{ m, k, cols, setCols, data, by, sort, setSort, picked, setPicked, open }} />}</div>}
    {dialog?.edit && <Modal wide title={dialog.edit === 'new' ? `New ${m.one.toLowerCase()}` : m.one} onClose={() => { setDialog(null); reload() }}><Form k={k} id={String(dialog.edit)} query={query} dialog onDone={() => done()} /></Modal>}
    {dialog?.bulk && <Bulk {...{ m, k, ids: [...picked], report, fail }} onClose={() => setDialog(null)} />}
    {dialog?.import && <Import {...{ m, k, fail }} onClose={() => setDialog(null)} onDone={r => { const t = `${r.created} added${r.updated ? `, ${r.updated} updated` : ''}`; if (r.errors.length) { toast(`${t}, ${r.errors.length} failed`, 'bad'); setPicked(new Set()); reload() } else { toast(t); done() } }} />}
    {dialog?.upload && <Upload {...{ m, k, toast, fail }} onClose={() => setDialog(null)} />}
    {dialog?.action && <ActionDialog k={k} doc={dialog.doc} action={dialog.action} preset={dialog.preset} onClose={() => setDialog(null)} onDone={r => done(r.message)} />}
  </div>
}

function FilterMenu({ m, named, flip, addCustom }) {
  const [c, set] = useState({ field: m.columns.find(x => m.fields[x]) || Object.keys(m.fields)[0], op: 'has', value: null })
  return <>{m.filters.map(([n]) => <Item key={n} keep on={named.includes(n)} onClick={() => flip(n)}>{tr(n)}</Item>)}
    <div className="sub"><label>Date range<select value="" onChange={e => { const [fld, i] = e.target.value.split('|'), r = ranges()[i]; addCustom({ field: fld, op: 'gte', value: r[1] }, { field: fld, op: 'lte', value: isLongDate(m, fld) ? r[2] + 'T23:59' : r[2] }) }}><option value="">Choose</option>{m.dateFilters.map(d => <optgroup key={d} label={fieldOf(m, d).label}>{ranges().map((r, i) => <option key={i} value={`${d}|${i}`}>{r[0]}</option>)}</optgroup>)}</select></label></div>
    <form className="sub" onSubmit={e => { e.preventDefault(); addCustom(asValue(m, c)) }}><b>{tr('Custom filter')}</b><Condition {...{ m, c, set }} /><button className="btn">Add filter</button></form></>
}
const isLongDate = (m, k) => fieldOf(m, k).type === 'dt'

const AGO = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
function Cell({ f, d, k }) {
  const v = valueAt(d, f.key)
  if (f.type === 'state') return <State s={v} />
  if (f.key === 'dueDate' && v && d.due > 0) { const n = Math.round((new Date(v) - new Date(today())) / 864e5); if (Math.abs(n) < 100) return <span title={date(v)} className={n < 0 ? 'late' : ''}>{AGO.format(n, 'day')}</span> }
  if (f.key === 'transportMode' && v) return <span className="mode"><Icon n={v} size={16} />{LISTS.mode[v]}</span>
  if (f.type === 'tags') return v?.map(t => <span className="tag" key={t}>{t}</span>) || null
  if (f.type === 'bool') return v ? <Icon n="check" size={16} /> : null
  return f.key === 'ref' ? <b className="ref">{v}</b> : ['sel', 'radio'].includes(f.type) ? (LISTS[f.opt]?.[v] && !Array.isArray(LISTS[f.opt]) ? LISTS[f.opt][v] : v) : show(f, v)
}
function Table({ m, k, cols, setCols, data, by, sort, setSort, picked, setPicked, open }) {
  const [closed, setClosed] = useState(new Set()), fs = cols.map(c => fieldOf(m, c)).filter(Boolean), all = [...systemFields(m), ...Object.values(m.fields).filter(f => !['area', 'password', 'image'].includes(f.type))], ids = (data.rows || data.groups.flatMap(g => g.rows)).map(d => d._id)
  const toggle = id => setPicked(p => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n }), change = c => { store.set('cols.' + k, c); setCols(c) }
  const row = d => <tr key={d._id} className={picked.has(d._id) ? 'on' : ''} onClick={() => open(d)}><td className="tight" onClick={e => e.stopPropagation()}><input type="checkbox" aria-label={`Select ${d.display}`} checked={picked.has(d._id)} onChange={() => toggle(d._id)} /></td>{fs.map((f, i) => <td key={f.key} className={isNum(f) ? 'num' : ''}>{i === 0 && !m.editable ? <a href={`#/m/${k}/${d._id}`} onClick={e => { if (!e.ctrlKey && !e.metaKey) { e.preventDefault() } else e.stopPropagation() }}><Cell {...{ f, d, k }} />{!valueAt(d, f.key) && 'Open'}</a> : <Cell {...{ f, d, k }} />}</td>)}<td className="tight" onClick={e => e.stopPropagation()}><a href={`#/m/${k}/${d._id}`} target="_blank" rel="noopener" aria-label={`Open ${d.display} in a new tab`} className="faint"><Icon n="open" size={14} /></a></td></tr>
  const foot = rows => fs.some(f => f.type === 'money') && <tr className="sum"><td />{fs.map(f => <td key={f.key} className={isNum(f) ? 'num' : ''}>{f.type === 'money' && f.key !== 'rate' && money(rows.reduce((s, d) => s + (+valueAt(d, f.key) || 0), 0))}</td>)}<td /></tr>
  return <div className="table-wrap"><table className="grid"><thead><tr><th className="tight"><input type="checkbox" aria-label="Select all shown" checked={ids.length > 0 && ids.every(i => picked.has(i))} onChange={e => setPicked(new Set(e.target.checked ? ids : []))} /></th>{fs.map(f => <th key={f.key} className={isNum(f) ? 'num' : ''} aria-sort={sort?.field === f.key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}><button disabled={f.linked} onClick={() => setSort(sort?.field === f.key ? (sort.dir === 1 ? { field: f.key, dir: -1 } : null) : { field: f.key, dir: 1 })}>{tr(f.label)}{sort?.field === f.key && (sort.dir === 1 ? ' ↑' : ' ↓')}</button></th>)}<th className="tight"><Menu icon="dots" title="Choose columns" align="right"><div className="scroll">{all.map(f => <Item key={f.key} keep on={cols.includes(f.key)} onClick={() => change(cols.includes(f.key) ? (cols.length > 1 ? cols.filter(c => c !== f.key) : cols) : [...cols, f.key])}>{f.label}</Item>)}</div><Item onClick={() => change(m.columns)}>Reset columns</Item></Menu></th></tr></thead>
    {data.rows ? <tbody>{data.rows.map(row)}{foot(data.rows)}</tbody> : data.groups.map(g => { const name = groupName(m, by, g.value), shut = closed.has(name); return <tbody key={name}><tr className="grp"><td colSpan={fs.length + 2}><button aria-expanded={!shut} onClick={() => setClosed(s => { const n = new Set(s); shut ? n.delete(name) : n.add(name); return n })}><Icon n={shut ? 'right' : 'down'} size={14} />{name} <span>{g.count}</span></button></td></tr>{!shut && g.rows.map(row)}{!shut && g.count > g.rows.length && <tr className="muted"><td colSpan={fs.length + 2}>Showing the first {g.rows.length} of {g.count}. Filter to see the rest.</td></tr>}{!shut && foot(g.rows)}</tbody> })}</table></div>
}
const groupName = (m, by, v) => { const f = fieldOf(m, by); return v === null || v === undefined || v === '' ? 'Not set' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : isDate(f) ? new Date(v + '-01T00:00Z').toLocaleDateString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : LISTS[f.opt] && !Array.isArray(LISTS[f.opt]) ? LISTS[f.opt][v] || v : String(v) }

function Kanban({ m, k, by, data, open, write, setDialog, done, fail }) {
  const [over, setOver] = useState(null), folds = ['quote', 'shipment', 'master'].includes(m.card), change = write && by === 'state' && m.actions.find(a => a.key === 'changeStatus')
  const drop = async (state, id) => { setOver(null); const doc = data.groups.flatMap(g => g.rows).find(d => d._id === id); if (!doc || doc.state === state) return; if (['Cancelled', 'Disqualified', 'Closed', 'Completed', 'Job Close'].includes(state) || (NEXT[k]?.[doc.state] && !NEXT[k][doc.state].includes(state))) return setDialog({ action: change, doc, preset: { state } }); try { done((await api(`m/${k}/${id}/action/changeStatus`, { state })).message) } catch (e) { fail(e) } }
  const groups = change ? m.states.map(s => data.groups.find(g => g.value === s) || { value: s, count: 0, rows: [] }).filter(g => g.count || (folds || (m.states.length < 10 && !m.stateIf?.[g.value]))) : data.groups // empty columns of these boards are folded
  return <div className="kanban">{groups?.map(g => <section key={String(g.value)} className={`${over === g.value ? 'over' : ''} ${folds && !g.count ? 'thin' : ''}`} onDragOver={change ? e => { e.preventDefault(); setOver(g.value) } : undefined} onDragLeave={() => setOver(null)} onDrop={change ? e => { e.preventDefault(); drop(g.value, +e.dataTransfer.getData('id')) } : undefined}><h3>{groupName(m, by, g.value)}<span>{g.count}</span></h3>{g.rows.map(d => <a className="card" key={d._id} href={`#/m/${k}/${d._id}`} draggable={!!change} onDragStart={e => e.dataTransfer.setData('id', d._id)} onClick={e => { if (!e.ctrlKey && !e.metaKey) { e.preventDefault(); open(d) } }}><Card {...{ m, d }} /></a>)}{g.count > g.rows.length && <p className="muted">{g.count - g.rows.length} more. Filter to see them.</p>}</section>)}</div>
}
const Fin = ({ f = {}, rows }) => <table className="fin"><thead><tr><th /><th>Est.</th><th>Actual</th></tr></thead><tbody>{rows.map(([l, a, b]) => <tr key={l}><th>{l}</th><td>{compact(f[a] ?? 0)}</td><td>{compact(f[b] ?? 0)}</td></tr>)}<tr><th>Margin</th><td>{compact((f.estRev || 0) - (f.estCost || 0))}</td><td className={(f.actRev || 0) < (f.actCost || 0) ? 'neg' : ''}>{compact((f.actRev || 0) - (f.actCost || 0))}</td></tr></tbody></table>
const Parties = ({ d }) => ['Customer', 'Shipper', 'Consignee'].map(l => <div className="pair" key={l}><span>{tr(l)}</span>{d[l.toLowerCase()]?.name || '–'}</div>)
function Card({ m, d }) {
  const top = <div className="card-top"><b className="ref">{d.display}</b>{d.clientTag && <span className="tag">{d.clientTag.name}</span>}</div>
  if (m.card === 'shipment' || m.card === 'master') return <>{top}<div className="muted">{d[m.title] ? `${m.key === 'job' ? tr('Service Job No') : m.card === 'master' ? 'MBL' : 'HBL'}: ${d[m.title]}` : m.card === 'master' ? 'No MBL yet' : m.key === 'job' ? 'No job number yet' : 'No house number yet'}{d.date && ` · ${date(d.date)}`}</div><Route d={d} />{m.card === 'master' ? <div className="who">{d.houseCount || 0} house{d.houseCount === 1 ? '' : 's'} · {d.cargoType}</div> : <Parties d={d} />}<Fin f={d.fin} rows={[['Receivable', 'estRev', 'actRev'], ['Payable', 'estCost', 'actCost']]} /></>
  if (m.card === 'quote') return <>{top}<div className="muted">{date(d.date)}{d.salesAgent && ` · ${d.salesAgent.name}`}</div>{d.quoteFor === 'Service Job' ? <div className="who">{d.serviceJobType?.name || 'Service job'}</div> : <Route d={d} />}<Parties d={d} /><dl className="trio" aria-label={tr('Estimated')}><div><dt>Est. revenue</dt><dd>{compact(d.totals?.revenue)}</dd></div><div><dt>Est. cost</dt><dd>{compact(d.totals?.cost)}</dd></div><div><dt>Est. profit</dt><dd>{compact(d.totals?.profit)}</dd></div></dl></>
  if (m.card === 'org') return <>{top}<div className="muted">{d.contactPerson}{d.country && ` · ${d.country.name}`}</div><div className="who">{d.email}</div><State s={d.state} /></>
  return <>{top}{m.columns.filter(c => !['ref', 'name', 'state'].includes(c) && valueAt(d, c)).slice(0, 4).map(c => <div className="pair" key={c}><span>{fieldOf(m, c).label}</span>{show(fieldOf(m, c), valueAt(d, c))}</div>)}{d.state && <State s={d.state} />}</>
}

function Calendar({ m, k, opt, open }) {
  const [mo, setMo] = useState(today().slice(0, 7)), [y, mm] = mo.split('-').map(Number), first = new Date(Date.UTC(y, mm - 1, 1)), start = new Date(first); start.setUTCDate(1 - ((first.getUTCDay() + 6) % 7))
  const days = Array.from({ length: 42 }, (_, i) => new Date(+start + i * 864e5).toISOString().slice(0, 10)), f = m.dateField
  const { data, error, reload } = useLoad(() => api(`m/${k}/search`, { ...opt, custom: [...opt.custom, { field: f, op: 'gte', value: days[0] }, { field: f, op: 'lte', value: days[41] }], limit: 500 }), [k, mo, JSON.stringify(opt)])
  const by = Map.groupBy(data?.rows || [], d => d[f]), step = n => setMo(new Date(Date.UTC(y, mm - 1 + n, 1)).toISOString().slice(0, 7))
  if (error) return <Problem text={error} retry={reload} />
  return <div className="calendar"><div className="cal-head"><Btn icon="left" aria-label="Previous month" onClick={() => step(-1)} /><h2>{first.toLocaleDateString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</h2><Btn icon="right" aria-label="Next month" onClick={() => step(1)} /><Btn onClick={() => setMo(today().slice(0, 7))}>Today</Btn><span className="muted">By {fieldOf(m, f).label.toLowerCase()}</span></div>
    <div className="cal-grid">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => <b key={d}>{d}</b>)}{days.map(d => <div key={d} className={`day ${d.startsWith(mo) ? '' : 'out'} ${d === today() ? 'now' : ''}`}><span>{+d.slice(8)}</span>{(by.get(d) || []).slice(0, 4).map(r => <button key={r._id} onClick={() => open(r)} title={`${r.display} ${r.customer?.name || ''}`}>{r.transportMode && <Icon n={r.transportMode} size={12} />}{r.display}</button>)}{by.get(d)?.length > 4 && <em>{by.get(d).length - 4} more</em>}</div>)}</div></div>
}
function Activities({ k }) {
  const { data, error, reload } = useLoad(() => api('m/activity/search', { domain: { docModel: k }, named: ['Open'], limit: 200 }), [k])
  if (error) return <Problem text={error} retry={reload} />
  if (data && !data.rows.length) return <Empty title="No open activities">Open a record and choose Schedule activity to plan a follow-up.</Empty>
  return <div className="table-wrap"><table className="grid"><thead><tr><th>Record</th><th>Activity</th><th>Type</th><th>Assigned to</th><th>Due</th></tr></thead><tbody>{data?.rows.map(a => <tr key={a._id} onClick={() => go(`m/${k}/${a.docId}`)}><td><a href={`#/m/${k}/${a.docId}`}>{a.docLabel}</a></td><td>{a.name}</td><td>{a.type}</td><td>{a.assignedTo?.name}</td><td className={a.dueDate < today() ? 'late' : ''}>{date(a.dueDate)}</td></tr>)}</tbody></table></div>
}

function Bulk({ m, k, ids, report, fail, onClose }) {
  const fs = Object.values(m.fields).filter(f => !m.readonly.includes(f.key) && f.type !== 'password'), [key, setKey] = useState(fs[0].key), [value, set] = useState(null), [busy, setBusy] = useState(false)
  const run = async () => { setBusy(true); try { report(await api(`m/${k}/bulk`, { ids, field: key, value })) } catch (e) { fail(e); setBusy(false) } }
  return <Modal title={`Update ${ids.length} records`} onClose={onClose} foot={<Btn kind="primary" disabled={busy} onClick={run}>Update {ids.length} records</Btn>}><div className="stack"><label>Field<select value={key} onChange={e => { setKey(e.target.value); set(null) }}>{fs.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}</select></label><div>New value<Input bare key={key} f={m.fields[key]} value={value} onChange={set} /></div></div></Modal>
}
// Adds a record, or finds the one with the same number, and attaches the chosen file to it.
function Upload({ m, k, toast, fail, onClose }) {
  const { form, find, label } = m.upload, [v, set] = useState({}), [file, setFile] = useState(null), [busy, setBusy] = useState(false)
  const run = async e => {
    e?.preventDefault(); if (!file) return toast('Choose a file first', 'bad'); if (file.size > 10 * 2 ** 20) return toast('That file is too large. The limit is 10 MB.', 'bad'); if (find && !v[find]?.trim()) return toast(`Enter the ${m.fields[find].label}`, 'bad')
    setBusy(true)
    try { const had = find && (await api(`m/${k}/search`, { domain: { [find]: v[find].trim() }, limit: 1 })).rows[0], d = had || await api('m/' + k, v); go(`m/${k}/${d._id}`); try { await api(`on/${k}/${d._id}/files?name=${encodeURIComponent(file.name)}`, file); toast(had ? `Attached to ${had.display}` : `${m.one} created with the file attached`) } catch (x) { fail(new Error(`The record is saved but the file was not attached: ${x.message}`)) } } catch (x) { fail(x); setBusy(false) }
  }
  return <Modal title={label} onClose={onClose} foot={<Btn kind="primary" disabled={busy} onClick={run}>{busy ? 'Uploading' : label}</Btn>}><form className="stack" onSubmit={run}><label>File<input type="file" onChange={e => setFile(e.target.files[0])} /></label>{form.map(f => <Field key={f.key} f={f} rec={v} edit onChange={(key, x) => set(o => ({ ...o, [key]: x }))} />)}<p className="muted">{find ? `If a record already has this ${m.fields[find].label}, the file is attached to it. ` : ''}The file is not read: fill in the other details on the record.</p></form></Modal>
}
function Import({ m, k, fail, onClose, onDone }) {
  const [text, setText] = useState(''), [file, setFile] = useState(''), [map, setMap] = useState({}), [busy, setBusy] = useState(false), rows = useMemo(() => parseCsv(text || '').filter(r => r.some(Boolean)), [text]), [head = [], ...body] = rows, fs = Object.values(m.fields).filter(f => !m.readonly.includes(f.key) && f.type !== 'password').concat(m.prefix ? SYSTEM.ref : []), norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '')
  const fieldFor = h => map[h] ?? fs.find(f => norm(f.label) === norm(h) || norm(f.key) === norm(h))?.key ?? ''
  const [failed, setFailed] = useState(null)
  const run = async () => { setBusy(true); try { const r = await api(`m/${k}/import`, { file, rows: body.map(r => Object.fromEntries(head.map((h, i) => [fieldFor(h), r[i]]).filter(x => x[0]))) }); setBusy(false); setFailed(r.errors.map(e => { const [, n, why] = /^Row (\d+): (.*)$/s.exec(e); return [...head.map((_, i) => body[n - 1][i] ?? ''), why] })); onDone(r) } catch (e) { fail(e); setBusy(false) } }
  if (failed?.length) return <Modal wide title={`Rows not imported: ${failed.length}`} onClose={onClose} foot={<Btn kind="primary" onClick={() => download(`${m.label} failed rows.csv`, toCsv([[...head, 'Error'], ...failed]))}>Download failed rows</Btn>}><p>The other rows are saved. Correct these in the file and import that file again.</p><div className="table-wrap"><table className="grid plain"><thead><tr><th>{head[0]}</th><th>Problem</th></tr></thead><tbody>{failed.slice(0, 50).map((r, i) => <tr key={i}><td>{r[0]}</td><td>{r.at(-1)}</td></tr>)}</tbody></table></div></Modal>
  return <Modal wide title={`Import ${m.label.toLowerCase()}`} onClose={onClose} foot={<><Btn onClick={() => download(`${m.label} template.csv`, toCsv([fs.map(f => f.label)]))}>Download template</Btn><Btn kind="primary" disabled={busy || !body.length || !head.some(fieldFor)} onClick={run}>{busy ? 'Importing' : `Import ${body.length} rows`}</Btn></>}><div className="stack"><p>Choose an Excel (.xlsx) or CSV file. The first row must hold column names. Linked records, such as a country, are matched by name, code or reference.{m.prefix && ' A Reference column updates that record instead of adding one.'}</p><Input f={{ key: 'csv', type: 'csv', label: 'File', onFile: setFile }} value={text} onChange={v => setText(v || '')} />{body.length > 0 && <table className="grid"><thead><tr><th>Column</th><th>Example</th><th>Field</th></tr></thead><tbody>{head.map((h, i) => <tr key={i}><td>{h}</td><td>{body[0][i]}</td><td><select aria-label={`Field for ${h}`} value={fieldFor(h)} onChange={e => setMap({ ...map, [h]: e.target.value })}><option value="">Skip</option>{fs.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}</select></td></tr>)}</tbody></table>}</div></Modal>
}
