// An amount in words, the way it is written on invoices and cheques: "USD One thousand two hundred five and 50/100".
const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' '), TENS = '  twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')
const small = n => [n >= 100 && `${ONES[Math.floor(n / 100)]} hundred`, n % 100 >= 20 ? TENS[Math.floor(n % 100 / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '') : n % 100 && ONES[n % 100]].filter(Boolean).join(' ')
export function inWords(amount, currency = '') {
  const cents = Math.round(Math.abs(Number(amount) || 0) * 100); let n = Math.floor(cents / 100); if (n >= 1e12) return ''
  const parts = []; for (const unit of ['', ' thousand', ' million', ' billion']) { if (n % 1000) parts.unshift(small(n % 1000) + unit); n = Math.floor(n / 1000) }
  const text = `${Number(amount) < 0 ? 'minus ' : ''}${parts.join(' ') || 'zero'} and ${String(cents % 100).padStart(2, '0')}/100`; return `${currency} ${text[0].toUpperCase()}${text.slice(1)}`.trim()
}
