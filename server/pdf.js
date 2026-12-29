// A small PDF writer for report files and a reader for the text in simple PDFs. No library is needed for either.
import { inflateRawSync, inflateSync } from 'node:zlib'

const W = 842, H = 595, M = 32 // A4 landscape, in points
const ascii = s => String(s ?? '').replace(/→/g, '->').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[^\x20-\x7E\xA0-\xFF]/g, '?')
const text = s => ascii(s).replace(/[\\()]/g, '\\$&')
const show = (c, v) => (v === null || v === undefined ? '' : c.type === 'money' ? Number(v).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : String(v))
export function reportPdf(r) {
  const cols = r.cols, num = c => ['num', 'money'].includes(c.type), rows = [...r.rows.map(x => [cols.map(c => show(c, x[c.key])), x.head]), ...(r.totals ? [[cols.map((c, i) => (i ? show(c, r.totals[c.key]) : 'Total')), true]] : [])]
  const want = cols.map((c, i) => Math.min(34, Math.max(c.label.length, ...rows.map(x => x[0][i].length), 4) + 1)), size = Math.min(8.5, (W - 2 * M) / (want.reduce((a, b) => a + b, 0) * 0.55)), ch = size * 0.55, x = []; let at = M
  for (const w of want) { x.push(at); at += w * ch }
  const line = (cells, y, bold) => cells.map((s, i) => { const max = Math.max(1, want[i] - 1), t = ascii(s).slice(0, max), dx = num(cols[i]) ? (max - t.length) * ch : 0; return `BT /F${bold ? 2 : 1} ${size.toFixed(2)} Tf ${(x[i] + dx).toFixed(1)} ${y.toFixed(1)} Td (${text(t)}) Tj ET` }).join('\n')
  const lh = size * 1.55, per = Math.floor((H - 2 * M - 50) / lh), pages = []
  for (let i = 0; i === 0 || i < rows.length; i += per) { const top = H - M - 44; pages.push([`BT /F4 14 Tf ${M} ${H - M - 8} Td (${text(r.title)}) Tj ET`, `BT /F3 9 Tf ${M} ${H - M - 23} Td (${text(r.asOf ? `As of ${r.to}` : `${r.from} to ${r.to}`)}) Tj ET`, line(cols.map(c => c.label), top, true), `0.5 w ${M} ${(top - 4).toFixed(1)} m ${W - M} ${(top - 4).toFixed(1)} l S`, ...rows.slice(i, i + per).map(([c, b], j) => line(c, top - lh * (j + 1) - 2, b)), `BT /F3 8 Tf ${W - M - 60} ${M - 12} Td (Page ${pages.length + 1} of ${Math.max(1, Math.ceil(rows.length / per))}) Tj ET`].join('\n')) }
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${7 + i * 2} 0 R`).join(' ')}] >>`, ...['Courier', 'Courier-Bold', 'Helvetica', 'Helvetica-Bold'].map(f => `<< /Type /Font /Subtype /Type1 /BaseFont /${f} /Encoding /WinAnsiEncoding >>`)]
  pages.forEach((p, i) => objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Contents ${8 + i * 2} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R /F4 6 0 R >> >> >>`, `<< /Length ${Buffer.byteLength(p, 'latin1')} >>\nstream\n${p}\nendstream`))
  let out = '%PDF-1.4\n'; const at_ = objs.map((o, i) => { const n = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return n }), start = out.length
  return Buffer.from(`${out}xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at_.map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`, 'latin1')
}

// ponytail: reads PDFs whose fonts use plain character codes, as most invoice programs print. Scans and subset fonts give no text; use an OCR service for those.
const LIMIT = 8 * 2 ** 20
const inflate = b => { for (const f of [inflateSync, inflateRawSync]) try { return f(b, { maxOutputLength: LIMIT }) } catch { /* try the next format */ } return null }
const literal = s => s.replace(/\\(\d{1,3}|[\s\S])/g, (_, c) => (/^\d/.test(c) ? String.fromCharCode(parseInt(c, 8)) : { n: '\n', r: '', t: '\t', b: '', f: '', '\n': '' }[c] ?? c))
const hex = s => { const b = Buffer.from(s.replace(/\s/g, ''), 'hex'); return b.length > 1 && b.length % 2 === 0 && b.every((x, i) => i % 2 || x === 0) ? b.filter((_, i) => i % 2).toString('latin1') : b.toString('latin1') }
export function pdfText(buf) {
  if (buf.subarray(0, 5).toString() !== '%PDF-') return buf.toString('utf8')
  const raw = buf.toString('latin1'), parts = []; let budget = LIMIT
  for (const m of raw.matchAll(/stream\r?\n/g)) {
    const a = m.index + m[0].length, b = raw.indexOf('endstream', a); if (b < 0) continue; const head = raw.slice(Math.max(0, m.index - 400), m.index), dict = head.slice(head.lastIndexOf('obj'))
    if (/\/Subtype\s*\/Image|\/FontFile|\/Length1/.test(dict)) continue
    const body = /FlateDecode/.test(dict) ? inflate(buf.subarray(a, b)) : buf.subarray(a, b); if (!body || (budget -= body.length) < 0) continue
    const s = body.toString('latin1'); if (!/\bBT\b/.test(s)) continue
    const items = []; let x = 0, y = 0, lx = 0, ly = 0, lead = 12; const add = t => t.trim() && items.push({ x, y, t: t.trim() })
    for (const [, block] of s.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)) {
      x = y = lx = ly = 0
      for (const o of block.matchAll(/(-?[\d.]+)\s+(-?[\d.]+)\s+(T[dD])\b|((?:-?[\d.]+\s+){6})Tm\b|(-?[\d.]+)\s+TL\b|(T\*)|\[((?:\((?:\\[\s\S]|[^\\)])*\)|[^\]])*)\]\s*TJ|\(((?:\\[\s\S]|[^\\)])*)\)\s*(?:Tj|'|")|<([\da-fA-F\s]+)>\s*Tj/g)) {
        if (o[3]) { lx += +o[1]; ly += +o[2]; if (o[3] === 'TD') lead = -o[2]; x = lx; y = ly } else if (o[4]) { const n = o[4].trim().split(/\s+/).map(Number); x = lx = n[4]; y = ly = n[5] } else if (o[5]) lead = +o[5] || 12
        else if (o[6]) { ly -= lead; x = lx; y = ly } else if (o[7] !== undefined) { let t = ''; for (const p of o[7].matchAll(/\(((?:\\[\s\S]|[^\\)])*)\)|<([\da-fA-F\s]+)>|(-?[\d.]+)/g)) t += p[1] !== undefined ? literal(p[1]) : p[2] ? hex(p[2]) : +p[3] < -200 ? ' ' : ''; add(t); x += t.length * 5 } else { const t = o[8] !== undefined ? literal(o[8]) : hex(o[9]); add(t); x += t.length * 5 }
      }
    }
    const rows = []; for (const i of items.sort((p, q) => q.y - p.y)) { const r = rows.at(-1); if (r && Math.abs(r.y - i.y) < 3) r.items.push(i); else rows.push({ y: i.y, items: [i] }) }
    parts.push(rows.map(r => r.items.sort((p, q) => p.x - q.x).map(i => i.t).join('  ')).join('\n'))
  }
  return parts.join('\n').replace(/[^\S\n]+$/gm, '')
}
