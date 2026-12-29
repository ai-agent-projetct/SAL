// Fills Word templates. A .docx file is a zip with XML inside; Node reads and writes both without a library.
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib'
import { Fail } from './core.js'

const LIMIT = 30 * 2 ** 20 // unpacked, so a small file cannot fill the memory
export function unzip(buf) {
  const bad = () => { throw new Fail('That is not a Word file (.docx)') }, end = buf.lastIndexOf('PK\x05\x06', undefined, 'latin1'); if (end < 0) bad()
  const files = new Map(); let at = buf.readUInt32LE(end + 16), left = LIMIT
  try {
    for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
      if (buf.readUInt32LE(at) !== 0x02014b50) bad()
      const method = buf.readUInt16LE(at + 10), size = buf.readUInt32LE(at + 20), n = buf.readUInt16LE(at + 28), from = buf.readUInt32LE(at + 42), name = buf.toString('utf8', at + 46, at + 46 + n)
      const start = from + 30 + buf.readUInt16LE(from + 26) + buf.readUInt16LE(from + 28), raw = buf.subarray(start, start + size), data = method === 8 ? inflateRawSync(raw, { maxOutputLength: left }) : method === 0 ? raw : bad()
      left -= data.length; if (left <= 0) bad(); files.set(name, data); at += 46 + n + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32)
    }
  } catch (e) { if (e instanceof Fail) throw e; bad() }
  if (!files.has('word/document.xml')) bad(); return files
}
export function zip(files) {
  const parts = [], list = []; let at = 0
  for (const [name, data] of files) {
    const n = Buffer.from(name), z = deflateRawSync(data), h = Buffer.alloc(26); h.writeUInt16LE(20, 0); h.writeUInt16LE(0x800, 2); h.writeUInt16LE(8, 4); h.writeUInt16LE(0x21, 8); h.writeUInt32LE(crc32(data), 10); h.writeUInt32LE(z.length, 14); h.writeUInt32LE(data.length, 18); h.writeUInt16LE(n.length, 22)
    const tail = Buffer.alloc(14); tail.writeUInt32LE(at, 10); parts.push(Buffer.from('PK\x03\x04', 'latin1'), h, n, z); list.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), h, tail, n); at += 30 + n.length + z.length
  }
  const dir = Buffer.concat(list), end = Buffer.alloc(22); end.write('PK\x05\x06', 'latin1'); end.writeUInt16LE(files.size, 8); end.writeUInt16LE(files.size, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, dir, end])
}

const xml = s => String(s ?? '').replace(/[\0-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'), plain = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
const TAG = /\{\{\s*([^{}]+?)\s*\}\}/g, P = /<w:p(?: [^>]*)?(?<!\/)>[\s\S]*?<\/w:p>/g, T = /<w:t(?: [^>]*)?(?<!\/)>([\s\S]*?)<\/w:t>/g, ROW = /<w:tr(?: [^>]*)?>[\s\S]*?<\/w:tr>/g
// Word may split one {{field}} over several pieces of text: the value goes where it starts, the rest is taken out.
const fillText = (part, value) => part.replace(P, p => {
  const runs = [...p.matchAll(T)].map(m => plain(m[1])), all = runs.join(''); if (!all.includes('{{')) return p
  for (const m of [...all.matchAll(TAG)].reverse()) {
    let from = m.index, len = m[0].length, first = true
    for (let i = 0, pos = 0; i < runs.length && len > 0; i++) { const n = runs[i].length, a = from - pos; if (a < n) { const take = Math.min(len, n - a); runs[i] = runs[i].slice(0, a) + (first ? String(value(m[1]) ?? '') : '') + runs[i].slice(a + take); first = false; len -= take; from += take } pos += n }
  }
  let i = 0; return p.replace(T, () => `<w:t xml:space="preserve">${xml(runs[i++]).replace(/\r?\n/g, '</w:t><w:br/><w:t xml:space="preserve">')}</w:t>`)
})
// value(name) gives a text; rows(name) gives the records of a table such as "lines", or nothing. A table row that holds {{lines.price}} is repeated for each of them.
// ponytail: a repeated row may not contain another table.
export function fill(buf, value, rows) {
  const files = unzip(buf)
  for (const [name, data] of files) if (/^word\/(document|header\d*|footer\d*)\.xml$/.test(name)) files.set(name, Buffer.from(fillText(data.toString('utf8').replace(ROW, row => {
    const text = [...row.matchAll(T)].map(m => plain(m[1])).join(''), key = [...text.matchAll(TAG)].map(m => m[1].split('.')[0]).find(k => rows(k)); if (!key) return row
    return rows(key).map(r => fillText(row, tag => (tag.startsWith(key + '.') ? r(tag.slice(key.length + 1)) : value(tag)))).join('') // no lines, no row
  }), value)))
  return zip(files)
}

// ---------- a first template to change in Word ----------
const para = (t, style = '') => `<w:p><w:r><w:rPr>${style}</w:rPr><w:t xml:space="preserve">${xml(t)}</w:t></w:r></w:p>`, big = '<w:b/><w:sz w:val="36"/>', mid = '<w:b/><w:sz w:val="26"/>', bold = '<w:b/>'
const table = rows => `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${['top', 'bottom', 'insideH'].map(b => `<w:${b} w:val="single" w:sz="4" w:color="B8C4CA"/>`).join('')}</w:tblBorders></w:tblPr><w:tblGrid>${rows[0].map(() => '<w:gridCol/>').join('')}</w:tblGrid>${rows.map((r, i) => `<w:tr>${r.map((c, j) => `<w:tc><w:tcPr/>${para(c, i === 0 && r.length > 2 || r.length === 2 && j === 0 ? bold : '')}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>${para('')}`
export function sample(title, fields, tables) {
  const body = para('{{company.name}}', bold) + para(`${title} {{display}}`, big) + table(fields.map(f => [f.label, `{{${f.key}}}`])) + tables.map(t => para(t.label, mid) + table([t.cols.map(c => c.label), t.cols.map(c => `{{${t.key}.${c.key}}}`)])).join('') + para('{{terms}}') + para('Printed on {{today}}')
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  return zip(new Map(Object.entries({
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  }).map(([k, v]) => [k, Buffer.from(v)])))
}
