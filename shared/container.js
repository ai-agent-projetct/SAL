// ISO 6346: three letters of the owner, then U, J or Z, a serial number of six digits, and a check digit made from the first ten characters.
const value = c => { if (c <= '9') return +c; const n = c.charCodeAt(0) - 55; return n + Math.floor((n - 1) / 10) } // letters count from 10 and leave out 11, 22 and 33
export const checkDigit = first10 => [...first10].reduce((s, c, i) => s + value(c) * 2 ** i, 0) % 11 % 10
export const tidyContainer = no => { const t = String(no).toUpperCase().replace(/[\s./-]/g, ''); return /^[A-Z]{4}\d{7}$/.test(t) ? t : String(no).trim() }
// What is wrong with a tidied number, or an empty text.
export const containerProblem = no => (!/^[A-Z]{3}[UJZ]\d{7}$/.test(no) ? 'a container number has 4 letters, the last one U, J or Z, and then 7 digits, for example CSQU3054383' : checkDigit(no.slice(0, 10)) !== +no[10] ? `the last digit should be ${checkDigit(no.slice(0, 10))}. Check the number for a typing mistake` : '')
