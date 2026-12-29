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
const cell = (v, ref, bold) => {
  if (v === null || v === undefined || v === '') return ''
  if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${Number.isInteger(v) ? '' : ' s="3"'}><v>${v}</v></c>`
  if (isDay(v)) return `<c r="${ref}" s="2"><v>${Date.parse(v) / 864e5 + 25569}</v></c>`
  return `<c r="${ref}"${bold ? ' s="1"' : ''} t="inlineStr"><is><t xml:space="preserve">${esc(v === true ? 'Yes' : v === false ? 'No' : v)}</t></is></c>`
}
export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
// The first row is the heading.
export function toXlsx(rows, title = 'Sheet1') {
  const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', pack = 'http://schemas.openxmlformats.org/package/2006', type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
  const width = i => Math.min(60, Math.max(10, rows.reduce((w, r) => Math.max(w, String(r[i] ?? '').length), 0) + 2)), name = title.replace(/[[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').slice(0, 31).trim() || 'Sheet1', cols = rows.reduce((n, r) => Math.max(n, r.length), 0)
  return store({
    '[Content_Types].xml': `${xml}<Types xmlns="${pack}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${type}worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}styles+xml"/></Types>`,
    '_rels/.rels': `${xml}<Relationships xmlns="${pack}/relationships"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${xml}<workbook xmlns="${ns}" xmlns:r="${office}"><sheets><sheet name="${esc(name)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${xml}<Relationships xmlns="${pack}/relationships"><Relationship Id="rId1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${office}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `${xml}<styleSheet xmlns="${ns}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="4"><xf/><xf fontId="1" applyFont="1"/><xf numFmtId="164" applyNumberFormat="1"/><xf numFmtId="4" applyNumberFormat="1"/></cellXfs></styleSheet>`,
    'xl/worksheets/sheet1.xml': `${xml}<worksheet xmlns="${ns}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${cols ? `<cols>${Array.from({ length: cols }, (_, i) => `<col min="${i + 1}" max="${i + 1}" width="${width(i)}" customWidth="1"/>`).join('')}</cols>` : ''}<sheetData>${rows.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => cell(v, letters(j) + (i + 1), i === 0 || r[0] === 'Total')).join('')}</row>`).join('')}</sheetData></worksheet>`,
  })
}
