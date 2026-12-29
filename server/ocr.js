// Reads the text in photos and scanned pages on this computer. Nothing is sent to an outside service.
import { fileURLToPath } from 'node:url'
import { createWorker } from 'tesseract.js'
import { Fail } from './core.js'

const DATA = fileURLToPath(new URL('../node_modules/@tesseract.js-data/eng/4.0.0_best_int', import.meta.url)), PAGES = 5, PIXELS = 40e6 // ponytail: English and European letters only, add a language package for Arabic
const isPng = b => b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')), isJpeg = b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
export const isImage = b => isPng(b) || isJpeg(b)
// Width times height from the file header, so a tiny file cannot unpack into a huge picture.
export function pixels(b) {
  if (isPng(b)) return b.length > 24 ? b.readUInt32BE(16) * b.readUInt32BE(20) : Infinity
  for (let i = 2; i + 9 < b.length;) { if (b[i] !== 0xff) { i++; continue } const m = b[i + 1]; if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return b.readUInt16BE(i + 5) * b.readUInt16BE(i + 7); i += m === 0xff ? 1 : 2 + (m >= 0xd0 && m <= 0xd9 ? 0 : b.readUInt16BE(i + 2)) } return Infinity
}
// The page photos inside a scanned PDF.
export function pdfScans(buf) {
  if (buf.subarray(0, 5).toString() !== '%PDF-') return []; const raw = buf.toString('latin1'), out = []
  for (const m of raw.matchAll(/stream\r?\n/g)) { const head = raw.slice(Math.max(0, m.index - 600), m.index), dict = head.slice(head.lastIndexOf(' obj')); if (!/\/Subtype\s*\/Image/.test(dict) || !/\/DCTDecode/.test(dict)) continue; const a = m.index + m[0].length, b = raw.indexOf('endstream', a), x = buf.subarray(a, b); if (b > 0 && isJpeg(x) && x.length > 5000) out.push(x) }
  return out
}
let line = Promise.resolve() // one document at a time, it uses a whole processor core
export const readScans = images => { const r = line.then(() => read(images)); line = r.catch(() => {}); return r }
async function read(images) {
  if (images.some(b => pixels(b) > PIXELS)) throw new Fail('That picture is too large. Use one below 40 megapixels.'); let late = false, broken; const w = await createWorker('eng', 1, { langPath: DATA, cacheMethod: 'none', errorHandler: e => { broken = e } })
  const stop = new Promise((_, no) => { const t = setTimeout(() => { late = true; no(new Fail('Reading took too long. Try a smaller or sharper scan.')) }, 9e4); t.unref() })
  try { const parts = []; for (const b of images.slice(0, PAGES)) parts.push((await Promise.race([w.recognize(b), stop])).data.text); return parts.join('\n') } catch (e) { if (late) throw e; throw new Fail('That picture could not be read. Save it again as JPG or PNG.') } finally { stop.catch(() => {}); if (broken && !late) console.error('Scan reader:', broken); await w.terminate() }
}
