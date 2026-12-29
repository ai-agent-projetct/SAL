// The description of the API for other programs, built from the same schema as the screens.
import { MODELS, PRIVATE } from '../shared/schema.js'

const TYPES = { num: { type: 'number' }, money: { type: 'number' }, bool: { type: 'boolean' }, date: { type: 'string', format: 'date' }, dt: { type: 'string', format: 'date-time' }, tags: { type: 'array', items: { type: 'string' } }, rel: { $ref: '#/components/schemas/Link' }, rels: { type: 'array', items: { $ref: '#/components/schemas/Link' } } }
const prop = f => ({ title: f.label, ...(TYPES[f.type] || { type: 'string' }) })
const json = schema => ({ content: { 'application/json': { schema } } }), ref = k => ({ $ref: `#/components/schemas/${k}` }), id = { name: 'id', in: 'path', required: true, schema: { type: 'integer' } }
export function openApi(url) {
  const open = Object.entries(MODELS).filter(([k]) => !PRIVATE.includes(k)), paths = {}, schemas = { Link: { type: 'object', properties: { id: { type: 'integer' }, name: { type: 'string' } } } }
  for (const [k, m] of open) {
    const lines = Object.entries(m.lines).map(([key, l]) => [key, { type: 'array', items: { type: 'object', properties: Object.fromEntries((l.fields || l.cols || l).map(f => [f.key, prop(f)])) } }]), tag = { tags: [m.label] }
    schemas[k] = { type: 'object', required: m.required, properties: { ...(m.states ? { state: { type: 'string', enum: m.states, readOnly: true } } : {}), ...Object.fromEntries(Object.values(m.fields).filter(f => f.type !== 'password').map(f => [f.key, { ...prop(f), ...(m.readonly.includes(f.key) ? { readOnly: true } : {}) }])), ...Object.fromEntries(lines) } }
    paths[`/api/m/${k}/search`] = { post: { ...tag, summary: `Search ${m.label}`, requestBody: json({ type: 'object', properties: { q: { type: 'string' }, limit: { type: 'integer' }, skip: { type: 'integer' } } }), responses: { 200: { description: 'Rows and total', ...json({ type: 'object', properties: { rows: { type: 'array', items: ref(k) }, total: { type: 'integer' } } }) } } } }
    if (!m.noCreate) paths[`/api/m/${k}`] = { post: { ...tag, summary: `Create ${m.one || m.label}`, requestBody: json(ref(k)), responses: { 201: { description: 'Created', ...json(ref(k)) } } } }
    paths[`/api/m/${k}/{id}`] = { parameters: [id], get: { ...tag, summary: `Read ${m.one || m.label}`, responses: { 200: { description: 'The record', ...json({ type: 'object', properties: { doc: ref(k) } }) } } }, put: { ...tag, summary: `Change ${m.one || m.label}`, requestBody: json(ref(k)), responses: { 200: { description: 'Saved' } } } }
    if (m.actions.length) paths[`/api/m/${k}/{id}/action/{action}`] = { parameters: [id, { name: 'action', in: 'path', required: true, schema: { type: 'string', enum: m.actions.map(a => a.key) } }], post: { ...tag, summary: `Run a button on ${m.one || m.label}`, responses: { 200: { description: 'Done' } } } }
  }
  return { openapi: '3.0.3', info: { title: 'Portlane API', version: '1.0.0', description: 'Send the key as "Authorization: Bearer plk_…". Keys are made under Administration, API Keys.' }, servers: [{ url }], security: [{ key: [] }], paths, components: { securitySchemes: { key: { type: 'http', scheme: 'bearer' } }, schemas } }
}
