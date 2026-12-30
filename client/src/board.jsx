// The Dashboard section: search bar, cards with View, charts and downloads. What each card holds comes from server/dash.js.
import { useEffect, useRef, useState } from 'react'
import { DASHBOARDS, MODELS, fieldOf, listLabel } from '../../shared/schema.js'
import { XLSX, toXlsx } from '../../shared/xlsx.js'
import { api, date, download, go, money, number, show, t as tr, today, useLoad } from './api.js'
import { Condition, OPS, asValue, isDate } from './filters.jsx'
import { Btn, Icon, Item, Menu, Problem, useApp } from './ui.jsx'

const excel = (title, rows) => download(`${title}.xlsx`, toXlsx(rows, 'Sheet1', 30.7), XLSX)
const read = x => { try { return JSON.parse(x) } catch { return undefined } }, enc = x => encodeURIComponent(JSON.stringify(x)), nameOf = f => [f].flat()[0]
const dateName = (m, f) => (f === 'createdAt' ? 'Create Date' : fieldOf(m, f).label)
const toggle = (list = [], x) => (list.includes(x) ? list.filter(y => y !== x) : [...list, x])

// ---------- date periods: months and quarters of the chosen years ----------
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const periodList = () => { const [y, m] = today().split('-').map(Number); return [[0, 1, 2].map(i => { const n = (m - 1 - i + 12) % 12; return [`m${n + 1}`, MONTHS[n], m - 1 - i < 0 ? y - 1 : y] }), [4, 3, 2, 1].map(q => [`q${q}`, `Q${q}`, y]), [0, 1, 2].map(i => [`y${y - i}`, String(y - i)])] }
// A month or quarter needs a year, so the first one brings its year along; without any year nothing is left.
function pickPeriod(codes, [code, , year]) { let c = toggle(codes, code); const years = c.some(x => x[0] === 'y'); if (!years) c = codes.includes(code) && code[0] === 'y' ? [] : [...c, `y${year}`]; return c.some(x => x[0] !== 'y') || code[0] === 'y' ? c : [] }
const periodName = codes => { const ys = codes.filter(c => c[0] === 'y').map(c => c.slice(1)), ps = codes.filter(c => c[0] !== 'y').map(c => (c[0] === 'm' ? MONTHS[c.slice(1) - 1] : c.toUpperCase())); return (ps.length ? ys.flatMap(y => ps.map(p => `${p} ${y}`)) : ys).join('/') }

// ---------- the chips of a search; also shown above the list a View button opens ----------
export function Chips({ name, s, set }) {
  const d = DASHBOARDS[name], m = MODELS[d.model], chips = []
  for (const g of d.groups) {
    const names = g.map(nameOf), on = names.filter(n => s.named?.includes(n)), dates = names.includes('Current Month') ? s.dates || [] : []
    if (on.length || dates.length) chips.push({ key: names[0], icon: 'filter', text: [...on.map(tr), ...dates.map(([f, c]) => `${tr(dateName(m, f))}: ${periodName(c)}`)].join(` ${tr('or')} `), drop: { ...s, named: s.named?.filter(n => !on.includes(n)), dates: dates.length ? [] : s.dates } })
  }
  for (const [f, xs] of Map.groupBy(s.find || [], x => x.field)) chips.push({ key: 'find' + f, label: d.find.find(x => x[0] === f)?.[1] || f, text: xs.map(x => x.value).join(` ${tr('or')} `), drop: { ...s, find: s.find.filter(x => x.field !== f) } })
  ;(s.custom || []).forEach((g, i) => chips.push({ key: 'custom' + i, icon: 'filter', text: g.map(c => { const f = fieldOf(m, c.field); return `${f.label} ${OPS(f).find(o => o[0] === c.op)?.[1]} ${['set', 'unset'].includes(c.op) ? '' : isDate(f) ? date(c.value) : f.type === 'sel' && c.op !== 'has' ? listLabel(f.opt, c.value) : c.value}`.trim() }).join(` ${tr('or')} `), drop: { ...s, custom: s.custom.filter((_, j) => j !== i) } }))
  return chips.map(c => <span className="chip facet" key={c.key}>{c.icon ? <Icon n={c.icon} size={13} /> : <b>{tr(c.label)}</b>}{c.text}<button type="button" aria-label={`Remove ${c.text}`} onClick={() => set(c.drop)}>×</button></span>)
}
function SearchBox({ name, s, set }) {
  const d = DASHBOARDS[name], [q, setQ] = useState(''), [at, setAt] = useState(0), box = useRef(), text = q.trim()
  const add = ([field]) => { set({ ...s, find: [...(s.find || []), { field, op: 'has', value: text }] }); setQ(''); setAt(0); box.current.focus() }
  const key = e => { if (e.key === 'Escape') setQ(''); if (!text) return; const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (step) { e.preventDefault(); setAt((at + step + d.find.length) % d.find.length) } if (e.key === 'Enter') { e.preventDefault(); add(d.find[at]) } }
  return <div className="searchbox" onClick={e => { if (e.target === e.currentTarget || e.target.closest('.facet, .icon')) box.current.focus() }}><Chips {...{ name, s, set }} /><input ref={box} role="combobox" aria-expanded={!!text} aria-controls="find-in" aria-activedescendant={text ? `find-${at}` : undefined} aria-label={`${tr('Search')} ${tr(d.label)}`} placeholder={tr('Search...')} value={q} onChange={e => { setQ(e.target.value); setAt(0) }} onKeyDown={key} onBlur={() => setTimeout(() => setQ(''), 200)} /><Icon n="search" size={16} />
    {text && <ul className="pop finds" id="find-in" role="listbox">{d.find.map((f, i) => <li key={f[0]} id={`find-${i}`} role="option" aria-selected={i === at} onPointerDown={e => e.preventDefault()} onMouseEnter={() => setAt(i)} onClick={() => add(f)}>{f[0] === '*' ? <b>{tr(f[1])}</b> : <>{tr('Search')} <b>{tr(f[1])}</b></>} {tr('for')}: <em>{text}</em></li>)}</ul>}</div>
}
const Fly = ({ label, on, children }) => <details className="fly" name="fly"><summary className="item"><span className="tick">{on && <Icon n="check" size={14} />}</span><span className="grow">{tr(label)}</span><Icon n="right" size={13} /></summary><div className="pop">{children}</div></details>
function Filters({ name, s, set }) {
  const d = DASHBOARDS[name], m = MODELS[d.model], first = { field: m.columns.find(x => m.fields[x]), op: 'has', value: null }, [cs, setCs] = useState([first])
  const setDate = (f, codes) => set({ ...s, dates: [...(s.dates || []).filter(x => x[0] !== f), ...(codes.length ? [[f, codes]] : [])] })
  return <Menu label="Filters" icon="filter"><div data-menu="">{d.groups.map(g => <div className="set" key={nameOf(g[0])}>{g.map(nameOf).map(n => <Item key={n} keep on={!!s.named?.includes(n)} onClick={() => set({ ...s, named: toggle(s.named, n) })}>{n}</Item>)}
    {g.includes('Current Month') && d.dates.map(f => { const codes = s.dates?.find(x => x[0] === f)?.[1] || []; return <Fly key={f} label={dateName(m, f)} on={codes.length > 0}>{periodList().map((part, i) => <div className="set" key={i}>{part.map(p => <Item key={p[0]} keep on={codes.includes(p[0])} onClick={() => setDate(f, pickPeriod(codes, p))}>{p[1]}</Item>)}</div>)}</Fly> })}</div>)}
    <div className="set"><Fly label="Add Custom Filter"><form className="customs" onSubmit={e => { e.preventDefault(); set({ ...s, custom: [...(s.custom || []), cs.map(c => asValue(m, c))] }); setCs([first]) }}>{cs.map((c, i) => <div className="custom" key={i}>{i > 0 && <span className="muted">{tr('or')}</span>}<Condition m={m} c={c} set={v => setCs(cs.map((x, j) => (j === i ? v : x)))} />{cs.length > 1 && <Btn icon="trash" kind="ghost" aria-label="Remove condition" onClick={() => setCs(cs.filter((_, j) => j !== i))} />}</div>)}<div className="row"><button className="btn primary">{tr('Apply')}</button><Btn icon="plus" onClick={() => setCs([...cs, first])}>Add a condition</Btn></div></form></Fly></div></div></Menu>
}
function Favorites({ name, title, s, set, favs, setFavs }) {
  const { fail, toast, user } = useApp(), run = async (p, body, method) => { try { setFavs(await api(`dash/${name}/favourite${p}`, body, method)); return true } catch (e) { fail(e) } }
  const save = async e => { e.preventDefault(); const f = e.target, v = new FormData(f), menu = f.closest('.menu'); if (await run('', { name: v.get('name'), home: !!v.get('home'), shared: !!v.get('shared'), s })) { toast('Search saved'); menu?.querySelector('.btn')?.click() } }
  return <Menu label="Favorites" icon="star">{favs.length > 0 && <div className="set">{favs.map(f => <div className="row" key={f._id}><Item on={JSON.stringify(f.s) === JSON.stringify(s)} onClick={() => set(f.s)}>{f.name}</Item>{(f.mine || user.role === 'Administrator') && <Btn icon="trash" kind="ghost" aria-label={`Delete ${f.name}`} onClick={() => confirm(`Delete the favourite ${f.name}${f.shared ? ' for all users' : ''}?`) && run('/' + f._id, undefined, 'DELETE')} />}</div>)}</div>}
    <Fly label="Save current search"><form className="sub" onSubmit={save}><input name="name" aria-label="Name" required maxLength={80} defaultValue={tr(title)} /><label className="inline"><input type="checkbox" name="home" />{tr('Use by default')}</label><label className="inline"><input type="checkbox" name="shared" />{tr('Share with all users')}</label><div><button className="btn primary">{tr('Save')}</button></div></form></Fly></Menu>
}

// ---------- charts ----------
// Eight checked colours in a fixed order; further rows are grey and are told apart by the legend and the tooltip.
const color = i => (i < 8 ? `var(--c${i + 1})` : 'var(--c0)'), ICON = { pie: 'pie', doughnut: 'ring', bar: 'chart', hbar: 'chart' }, CHART = { pie: 'Pie chart', doughnut: 'Doughnut chart', bar: 'Bar chart', hbar: 'Horizontal bar chart' }
const arc = (a, b, R, r) => { const p = (t, k) => `${(Math.sin(t) * k).toFixed(3)} ${(-Math.cos(t) * k).toFixed(3)}`, big = b - a > Math.PI ? 1 : 0; return `M${p(a, R)}A${R} ${R} 0 ${big} 1 ${p(b, R)}${r ? `L${p(b, r)}A${r} ${r} 0 ${big} 0 ${p(a, r)}` : 'L0 0'}Z` }
const ticks = max => { const raw = max / 4, mag = 10 ** Math.floor(Math.log10(raw)), step = Math.max(1, [1, 2, 5, 10].find(x => x * mag >= raw) * mag); return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step) }
export function Chart({ type, rows, at, unit, title, open, plain }) { // plain: one series, so one colour and no legend
  const [tip, setTip] = useState(null), data = rows.map((r, i) => ({ r, name: r.name.join(' - '), v: r.nums[at] || 0, c: plain ? color(0) : color(i) })), total = data.reduce((s, d) => s + d.v, 0)
  const on = d => ({ onPointerMove: e => setTip({ x: e.clientX, y: e.clientY, d }), onPointerLeave: () => setTip(null), onClick: () => open(d.r, d.name), className: 'hit' }), scale = ticks(Math.max(1, ...data.map(d => d.v))), top = scale.at(-1), short = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
  let body
  if (type === 'pie' || type === 'doughnut') { let a = 0; const shown = data.filter(d => d.v > 0), r = type === 'pie' ? 0 : 56
    body = <svg className="round" viewBox="-102 -102 204 204" role="img" aria-label={`${title}, ${CHART[type]}`}>{shown.length === 1 ? <g {...on(shown[0])} fill={shown[0].c}><circle r="100" />{r > 0 && <circle r={r} fill="var(--card)" />}</g> : shown.map((d, i) => { const from = a; a += d.v / total * 2 * Math.PI; return <path key={i} d={arc(from, a, 100, r)} fill={d.c} stroke="var(--card)" strokeWidth={shown.length > 60 ? 0.5 : 2} {...on(d)} /> })}</svg>
  } else if (type === 'bar') { const H = 240, B = 52, L = 40, step = Math.max(26, 420 / Math.max(1, data.length)), W = L + step * data.length + 8, bw = Math.min(40, step - 6), y = v => 8 + (H - B - 8) * (1 - v / top)
    body = <div className="wide"><svg style={{ width: W > 480 ? W : '100%' }} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}, ${CHART[type]}`}>{scale.map(v => <g key={v}><line x1={L} x2={W} y1={y(v)} y2={y(v)} className="gridline" /><text x={L - 6} y={y(v) + 4} textAnchor="end">{number(v)}</text></g>)}{data.map((d, i) => { const x = L + step * i + (step - bw) / 2, h = H - B - y(d.v), q = Math.min(4, h); return <g key={i} {...on(d)}><rect x={L + step * i} y={0} width={step} height={H - B} fill="transparent" />{h > 0 && <path fill={d.c} d={`M${x} ${H - B}v${q - h}q0 ${-q} ${q} ${-q}h${bw - 2 * q}q${q} 0 ${q} ${q}v${h - q}z`} />}<text transform={`translate(${x + bw / 2 + 4} ${H - B + 12}) rotate(-35)`} textAnchor="end">{short(d.name, 11)}</text></g> })}</svg></div>
  } else { const W = 480, L = 128, R = 8, step = 28, H = step * data.length, x = v => L + (W - L - R) * v / top
    body = <div className="tall"><svg viewBox={`0 0 ${W} ${H + 22}`} role="img" aria-label={`${title}, ${CHART[type]}`}>{scale.map(v => <g key={v}><line x1={x(v)} x2={x(v)} y1={0} y2={H} className="gridline" /><text x={x(v)} y={H + 16} textAnchor={v === top ? 'end' : 'middle'}>{number(v)}</text></g>)}{data.map((d, i) => { const w = x(d.v) - L, q = Math.min(4, w); return <g key={i} {...on(d)}><rect x={0} y={step * i} width={W} height={step} fill="transparent" /><text x={L - 8} y={step * i + 18} textAnchor="end">{short(d.name, 18)}</text>{w > 0 && <path fill={d.c} d={`M${L} ${step * i + 5}h${w - q}q${q} 0 ${q} ${q}v${18 - 2 * q}q0 ${q} ${-q} ${q}h${q - w}z`} />}</g> })}</svg></div> }
  return <div className={plain ? 'plot one' : 'plot'}>{body}{!plain && <ul className="keys">{data.map((d, i) => <li key={i} {...on(d)}><i style={{ background: d.c }} /><span>{d.name}</span></li>)}</ul>}{tip && <div className="tip" role="status" style={{ left: Math.min(tip.x + 14, innerWidth - 230), top: tip.y + 14 }}><b>{tip.d.name}</b><div><i style={{ background: tip.d.c }} />{tr(unit)} <strong>{number(tip.d.v)}</strong>{total > 0 && ` (${(tip.d.v / total * 100).toFixed(1)}%)`}</div></div>}</div>
}

// ---------- cards ----------
function Card({ c, name, s }) {
  const [size, setSize] = useState(5), [page, setPage] = useState(0), [chart, setChart] = useState(null), [at, setAt] = useState(0), n = c.rows.length, from = Math.min(page, Math.max(0, Math.ceil(n / size) - 1)) * size, title = c.sizes ? c.title.replace('Top 5', `Top ${size}`) : c.title
  const link = (r, more) => `m/${DASHBOARDS[name].model}?dash=${enc({ name, card: c.key, key: r.key, title, s, ...more })}`, move = by => setPage(from / size + by)
  return <section className={`dash-card w${c.w}`} aria-label={tr(title)}><header><h2>{tr(title)}</h2>
    {!chart && <>{from > 0 && <Btn icon="left" aria-label="Previous" title="Previous" onClick={() => move(-1)} />}<span className="count">{n ? from + 1 : 0}-{Math.min(n, from + size)} / {n}</span>{from + size < n && <Btn icon="right" aria-label="Next" title="Next" onClick={() => move(1)} />}</>}
    {!chart && c.sizes && <select aria-label="Rows" value={size} onChange={e => { setSize(+e.target.value); setPage(0) }}>{[5, 10, 15, 20].map(x => <option key={x}>{x}</option>)}</select>}
    {chart && c.cols.length > 1 && <select aria-label="Measure" value={at} onChange={e => setAt(+e.target.value)}>{c.cols.map((x, i) => <option key={x} value={i}>{tr(x)}</option>)}</select>}
    {c.charts.map(x => (x === chart ? <Btn key={x} icon="list" aria-label="Show table" title="Table" onClick={() => setChart(null)} /> : <Btn key={x} icon={ICON[x]} aria-label={CHART[x]} title={CHART[x]} onClick={() => setChart(x)} />))}
    {!c.plain && <Btn icon="cloud" aria-label={`Download ${title}`} title="Download" onClick={() => excel(title, [[...c.heads, ...c.cols], ...c.rows.map(r => [...r.name, ...r.nums])])} />}</header>
    {chart ? <Chart type={chart} rows={c.rows} at={at} unit={c.cols[at]} title={title} open={(r, part) => go(link(r, { title: `${title} (${part})`, chart: true }))} /> : <div className="table-wrap"><table className="grid plain"><thead><tr>{n > 0 && <>{c.heads.map(h => <th key={h}>{tr(h)}</th>)}{c.cols.map(h => <th key={h}>{tr(h)}</th>)}</>}<th className="tight act">{tr('Action')}</th></tr></thead><tbody>{c.rows.slice(from, from + size).map(r => <tr key={r.key}>{r.name.map((x, i) => <td key={i}>{x}</td>)}{r.nums.map((v, i) => <td key={i}>{number(v)}</td>)}<td className="tight act"><a className="btn primary small" href={'#/' + link(r)} aria-label={`${tr('View')} ${r.name.join(' ')}`}><Icon n="eye" size={14} />{tr('View')}</a></td></tr>)}</tbody></table></div>}</section>
}
const big = t => (t.type === 'money' ? `${t.value < 0 ? '-' : ''}$${Math.abs(t.value) >= 1e6 ? `${(Math.abs(t.value) / 1e6).toFixed(1)}M` : Math.abs(t.value) >= 1e3 ? `${(Math.abs(t.value) / 1e3).toFixed(1)}k` : number(Math.abs(t.value))}` : t.label === 'Margin %' ? money(t.value) : number(t.value))

export function Board({ name, query }) {
  const { company, fail } = useApp(), d = DASHBOARDS[name], m = MODELS[d.model], title = { quote: 'Quote Dashboard', onboarding: 'Onboarding Dashboard', shipment: 'Shipment Dashboard', booking: 'Carrier Booking Dashboard' }[name]
  const [chosen, choose] = useState(() => read(query.s)), [favs, setFavs] = useState([]); useEffect(() => choose(read(query.s)), [query])
  const { data, error, reload, loading } = useLoad(() => api(`dash/${name}`, { s: chosen, company }), [name, company, JSON.stringify(chosen)]), s = chosen ?? data?.s ?? {}
  useEffect(() => { if (data) setFavs(data.favs) }, [data])
  const set = v => { history.replaceState(null, '', `#/d/${name}?s=${enc(v)}`); choose(v) } // the address keeps the search, for Back and for a reload
  const all = async () => { try { const { rows } = await api(`m/${d.model}/search`, { dash: { name, s }, company, limit: 5000 }); excel(`${m.one} (${m.key})`, [d.excel.map(c => c[0]), ...rows.map(r => d.excel.map(([, ...keys]) => { const k = keys.find(k => r[k]); return k ? show(fieldOf(m, k), r[k]) : '' }))]) } catch (e) { fail(e) } }
  return <div className="page board"><div className="board-bar"><h1>{tr(d.label)}</h1><SearchBox {...{ name, s, set }} /><div className="tools"><Btn icon="refresh" kind="primary" aria-label="Refresh" title="Refresh" onClick={reload} />{d.excel && <Btn icon="cloud" aria-label="Export all" title="Export all" onClick={all} />}</div><div className="tools"><Filters {...{ name, s, set }} /><Favorites {...{ name, title, s, set, favs, setFavs }} /></div></div>
    {error ? <Problem text={error} retry={reload} /> : !data ? <div className="loading" role="status">Loading</div> : <div className={`twelve ${loading ? 'busy' : ''}`}>{data.items.map(x => (x.heading ? <h2 className="w12" key={x.heading}>{tr(x.heading)}</h2> : x.tile ? <div className={`dash-card fact w${x.w}`} key={x.label}><b title={number(x.value)}>{big(x)}</b><span>{tr(x.label)}</span></div> : <Card key={name + x.key} c={x} name={name} s={s} />))}</div>}</div>
}
// Where a list or a record opened from a dashboard belongs: Quotes / Top 5 Customers / record.
export const fromDash = q => { const x = q?.dash && read(q.dash); return x && Object.hasOwn(DASHBOARDS, x.name) ? x : null }
export const DashCrumb = ({ at, to, here }) => <nav className="trail" aria-label="Breadcrumb"><a href={`#/d/${at.name}?s=${enc(at.s || {})}`}>{tr(DASHBOARDS[at.name].label)}</a><span>/</span>{to ? <><a href={to}>{tr(at.title)}</a><span>/</span><b>{here}</b></> : <b>{tr(at.title)}</b>}</nav>
