export function parseCsv(text) {
  const rows = [[]]; let cell = '', q = false
  const s = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  for (let i = 0; i < s.length; i++) { const c = s[i]
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++ } else q = false } else cell += c }
    else if (c === '"') q = true
    else if (c === ',') { rows.at(-1).push(cell.trim()); cell = '' }
    else if (c === '\n') { rows.at(-1).push(cell.trim()); cell = ''; rows.push([]) }
    else cell += c }
  rows.at(-1).push(cell.trim()); return rows.filter(r => r.length > 1 || r[0])
}
// A leading = + - @ would run as a formula when the file is opened in Excel, so such text gets an apostrophe.
const cell = v => { let s = v === null || v === undefined ? '' : String(v); if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
export const toCsv = rows => '\uFEFF' + rows.map(r => r.map(cell).join(',')).join('\r\n')
// The same without that apostrophe, for text that is read again and not opened in Excel.
export const plainCsv = rows => rows.map(r => r.map(v => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(',')).join('\n')
// A report as rows for a CSV file, with its totals line.
export const reportRows = r => [r.cols.map(c => c.label), ...r.rows.map(x => r.cols.map(c => x[c.key] ?? '')), ...(r.totals ? [r.cols.map((c, i) => (i ? r.totals[c.key] ?? '' : 'Total'))] : [])]
