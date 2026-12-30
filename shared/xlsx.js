// Writes a real Excel file (.xlsx) from rows, in the browser and on the server. An .xlsx is a zip with XML inside; the parts are stored without compression.
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => { for (let i = 0; i < 8; i++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1; return n })
const crc = b => { let c = -1; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0 }
function store(files) {
  const parts = [], dir = []; let at = 0, dirSize = 0
  const head = (size, fields) => { const b = new Uint8Array(size), v = new DataView(b.buffer); for (const [pos, n, long] of fields) long ? v.setUint32(pos, n, true) : v.setUint16(pos, n, true); return b }
  for (const [name, text] of Object.entries(files)) {
    const n = new TextEncoder().encode(name), d = new TextEncoder().encode(text), sum = crc(d), same = o => [[o, 20], [o + 2, 0x800], [o + 8, 0x21], [o + 10, sum, 1], [o + 14, d.length, 1], [o + 18, d.length, 1], [o + 22, n.length]]
    parts.push(head(30, [[0, 0x04034b50, 1], ...same(4)]), n, d); dir.push(head(46, [[0, 0x02014b50, 1], [4, 20], ...same(6), [42, at, 1]]), n); at += 30 + n.length + d.length; dirSize += 46 + n.length
  }
  const count = Object.keys(files).length, all = [...parts, ...dir, head(22, [[0, 0x06054b50, 1], [8, count], [10, count], [12, dirSize, 1], [16, at, 1]])], out = new Uint8Array(at + dirSize + 22)
  let pos = 0; for (const p of all) { out.set(p, pos); pos += p.length } return out
}
const esc = s => String(s).replace(/[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '').slice(0, 32767).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const letters = n => (n > 25 ? letters(Math.floor(n / 26) - 1) : '') + String.fromCharCode(65 + n % 26), isDay = v => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && v > '1900-03-01' && !Number.isNaN(Date.parse(v))
// Text goes in as text, so nothing can run as a formula. Styles: 1 bold, 2 date, 3 number with two decimals.
const cell = (v, ref, bold, wrap) => {
  if (v === null || v === undefined || v === '') return ''
  if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${Number.isInteger(v) ? '' : ' s="3"'}><v>${v}</v></c>`
  if (isDay(v)) return `<c r="${ref}" s="2"><v>${Date.parse(v) / 864e5 + 25569}</v></c>`
  return `<c r="${ref}"${bold ? ' s="1"' : wrap ? ' s="4"' : ''} t="inlineStr"><is><t xml:space="preserve">${esc(v === true ? 'Yes' : v === false ? 'No' : v)}</t></is></c>`
}
export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
// The first row is the heading. With `wide`, every column has that width and long text wraps.
export function toXlsx(rows, title = 'Sheet1', wide = 0) {
  const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', pack = 'http://schemas.openxmlformats.org/package/2006', type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
  const width = i => wide || Math.min(60, Math.max(10, rows.reduce((w, r) => Math.max(w, String(r[i] ?? '').length), 0) + 2)), name = title.replace(/[[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').slice(0, 31).trim() || 'Sheet1', cols = rows.reduce((n, r) => Math.max(n, r.length), 0)
  return store({
    '[Content_Types].xml': `${xml}<Types xmlns="${pack}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${type}worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}styles+xml"/></Types>`,
    '_rels/.rels': `${xml}<Relationships xmlns="${pack}/relationships"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${xml}<workbook xmlns="${ns}" xmlns:r="${office}"><sheets><sheet name="${esc(name)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${xml}<Relationships xmlns="${pack}/relationships"><Relationship Id="rId1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${office}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `${xml}<styleSheet xmlns="${ns}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="5"><xf/><xf fontId="1" applyFont="1"/><xf numFmtId="164" applyNumberFormat="1"/><xf numFmtId="4" applyNumberFormat="1"/><xf applyAlignment="1"><alignment wrapText="1"/></xf></cellXfs></styleSheet>`,
    'xl/worksheets/sheet1.xml': `${xml}<worksheet xmlns="${ns}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${cols ? `<cols>${Array.from({ length: cols }, (_, i) => `<col min="${i + 1}" max="${i + 1}" width="${width(i)}" customWidth="1"/>`).join('')}</cols>` : ''}<sheetData>${rows.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => cell(v, letters(j) + (i + 1), i === 0 || r[0] === 'Total', wide)).join('')}</row>`).join('')}</sheetData></worksheet>`,
  })
}

// ---------- reading ----------
const LIMIT = 1e8, ROWS = 20000, BROKEN = 'This is not an Excel file that Portlane can read, or it is damaged. Save it again as .xlsx, or as CSV.'
export const isXlsx = b => b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4, isOldExcel = b => b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0
const inflate = async part => {
  const parts = [], from = new Blob([part]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(); let size = 0
  for (let r; !(r = await from.read()).done;) { size += r.value.length; if (size > LIMIT) { await from.cancel(); throw new Error('This Excel file is too large. Split it into smaller files.') } parts.push(r.value) }
  return new Blob(parts).text()
}
const plain = s => s.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, x, d, n) => (x || d ? String.fromCodePoint(parseInt(x || d, x ? 16 : 10)) : { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[n] ?? all)).replace(/_x000D_/g, '')
const attr = (s, k) => { const m = new RegExp(`(?:^|\\s)(?:\\w+:)?${k}="([^"]*)"`).exec(s); return m && plain(m[1]) }, tags = (xml, t) => [...xml.matchAll(new RegExp(`<${t}(?=[\\s/>])([^>]*?)(?:/>|>([\\s\\S]*?)</${t}>)`, 'g'))]
const words = xml => tags(xml.replace(/<rPh[\s>][\s\S]*?<\/rPh>/g, ''), 't').map(m => plain(m[2] || '')).join('')
// What a number format means: a date, a percentage, or a code with leading zeros.
const kindOf = (id, code = '') => { const c = code.replace(/"[^"]*"|\\.|\[[^\]]*\]|_.|\*./g, '').split(';')[0]; return (id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58) || /[ymdhs]/i.test(c) ? 'date' : id === 9 || id === 10 || c.includes('%') ? 'percent' : /^0{2,}$/.test(c) ? c.length : null }
const number = (raw, kind, late) => {
  const n = Number(raw); if (raw === '' || !Number.isFinite(n)) return raw
  if (kind === 'date' && n >= 0) { const d = new Date(Math.round((n + (late ? 1462 : 0) - 25569) * 1440) * 6e4); if (Number.isNaN(+d)) return raw; const s = d.toISOString(), t = s.slice(11, 16); return n < 1 ? t : t === '00:00' ? s.slice(0, 10) : s.slice(0, 16) }
  if (kind === 'percent') return `${Number((n * 100).toPrecision(15))}%`
  const s = String(Number(n.toPrecision(15))); return kind > 0 ? s.padStart(kind, '0') : s // 0.1 + 0.2 is stored as 0.30000000000000004
}
const column = ref => [...ref.replace(/\d.*/, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1
// Opens an .xlsx file. Gives the names of its visible sheets and rows(name): every row as texts, at its own row number, dates as 2026-01-31.
// ponytail: formulas give the result that Excel saved last. Old .xls files and files with a password are refused.
export async function openXlsx(bytes) {
  if (isOldExcel(bytes)) throw new Error('This is an old .xls file, or it has a password. Open it in Excel and save it as .xlsx without a password.')
  const dir = new Map(), v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), read = async name => {
    const e = dir.get(name.toLowerCase()); if (!e) return ''
    const at = e.at + 30 + v.getUint16(e.at + 26, true) + v.getUint16(e.at + 28, true), part = bytes.subarray(at, at + e.size)
    return (e.packed ? await inflate(part) : new TextDecoder().decode(part)).replace(/(<\/?)[\w.-]+:/g, '$1')
  }
  try {
    let end = bytes.length - 22; while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--
    for (let i = 0, at = v.getUint32(end + 16, true), n = v.getUint16(end + 10, true); i < n; i++) { const len = v.getUint16(at + 28, true); dir.set(new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + len)).toLowerCase(), { packed: v.getUint16(at + 10, true) !== 0, size: v.getUint32(at + 20, true), at: v.getUint32(at + 42, true) }); at += 46 + len + v.getUint16(at + 30, true) + v.getUint16(at + 32, true) }
    const links = async of => { const cut = of.lastIndexOf('/') + 1, base = of.slice(0, cut); return tags(await read(`${base}_rels/${of.slice(cut)}.rels`), 'Relationship').map(([, a]) => { const t = attr(a, 'Target'); return { id: attr(a, 'Id'), type: attr(a, 'Type').split('/').pop(), to: t[0] === '/' ? t.slice(1) : base + t } }) }
    const main = (await links('')).find(l => l.type === 'officeDocument').to, near = await links(main), book = await read(main), late = /<workbookPr[^>]*date1904="(1|true)"/.test(book)
    const all = tags(book, 'sheet').map(([, a]) => ({ name: attr(a, 'name'), hidden: attr(a, 'state'), to: near.find(l => l.id === attr(a, 'id') && l.type === 'worksheet')?.to })).filter(s => s.to), open = all.filter(s => !s.hidden || s.hidden === 'visible'); if (!open.length) throw new Error()
    const part = type => { const l = near.find(x => x.type === type); return l ? read(l.to) : '' }, shared = tags(await part('sharedStrings'), 'si').map(m => words(m[2] || '')), style = await part('styles')
    const codes = new Map(tags(style, 'numFmt').map(([, a]) => [attr(a, 'numFmtId'), attr(a, 'formatCode')])), kinds = tags(tags(style, 'cellXfs')[0]?.[2] || '', 'xf').map(([, a]) => kindOf(+attr(a, 'numFmtId'), codes.get(attr(a, 'numFmtId'))))
    return { sheets: open.map(s => s.name), async rows(name) {
      const rows = []; let y = 0, wide = 0, full = 0
      for (const [, a, inner] of tags(await read(open.find(s => s.name === name).to), 'row')) {
        const row = []; let x = -1; y = +attr(a, 'r') || y + 1
        for (const [, c, body = ''] of tags(inner || '', 'c')) {
          const ref = attr(c, 'r'), type = attr(c, 't'), raw = plain(/<v[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1] || ''); x = ref ? column(ref) : x + 1
          const text = (type === 's' ? shared[+raw] ?? '' : type === 'inlineStr' ? words(body) : type === 'b' ? (raw === '1' ? 'Yes' : 'No') : !type || type === 'n' ? number(raw, kinds[+attr(c, 's') || 0], late) : raw).trim()
          if (text) { if (x > 500) throw new Error('This sheet has more than 500 columns.'); row[x] = text }
        }
        if (!row.length) continue
        if (++full > ROWS || y > ROWS * 5) throw new Error(`This sheet has more than ${ROWS.toLocaleString('en')} rows. Split it into smaller files.`)
        rows[y - 1] = row; wide = Math.max(wide, row.length)
      }
      return Array.from(rows, r => Array.from({ length: wide }, (_, i) => r?.[i] ?? ''))
    } }
  } catch (e) { if (e.constructor === Error && e.message) throw e; throw new Error(BROKEN) }
}
