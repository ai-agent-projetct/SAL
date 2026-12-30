import { SYSTEM, fieldOf } from '../../shared/schema.js'
import { isNum } from './api.js'
import { Input } from './ui.jsx'

export const isDate = f => ['date', 'dt'].includes(f.type)
export const OPS = f => (f.type === 'bool' ? [['is', 'is']] : [...(isNum(f) || isDate(f) ? [['is', 'is'], ['gte', 'at least'], ['lte', 'at most']] : [['has', 'contains'], ['is', 'is'], ['not', 'is not']]), ['set', 'is set'], ['unset', 'is not set']])
const opOf = (f, op) => (OPS(f).some(o => o[0] === op) ? op : OPS(f)[0][0])
// The condition as the server expects it.
export const asValue = (m, c) => { const f = fieldOf(m, c.field); return { field: c.field, op: opOf(f, c.op), value: f.type === 'rel' ? c.value?.name ?? c.value : c.value ?? (f.type === 'bool' ? false : '') } }
// One condition of a custom filter: field, comparison, value.
export function Condition({ m, c, set }) {
  const all = Object.values(m.fields).filter(f => !['password', 'area', 'image'].includes(f.type)), f = fieldOf(m, c.field), op = opOf(f, c.op)
  return <><select aria-label="Field" value={c.field} onChange={e => set({ field: e.target.value, op: 'has', value: null })}>{[...all, ...(m.states ? [SYSTEM.state] : [])].map(x => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
    <select aria-label="Condition" value={op} onChange={e => set({ ...c, op: e.target.value })}>{OPS(f).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
    {!['set', 'unset'].includes(op) && <Input bare f={['rel', 'tags', 'state'].includes(f.type) ? { ...f, type: f.type === 'state' ? 'state' : 'text' } : f.type === 'sel' && op === 'has' ? { ...f, type: 'text' } : f} states={m.states} value={c.value} onChange={value => set({ ...c, value })} />}</>
}
