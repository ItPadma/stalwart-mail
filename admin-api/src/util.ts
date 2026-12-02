import { randomInt } from 'node:crypto'

// Temporary password: easy to read (no 0/O, 1/l/I), always has upper, lower and digit.
// The person must change it at first sign-in.
export function tempPassword(): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const lower = 'abcdefghijkmnpqrstuvwxyz'
  const digits = '23456789'
  const all = upper + lower + digits
  const pick = (set: string) => set[randomInt(set.length)]
  const chars = [pick(upper), pick(lower), pick(digits), ...Array.from({ length: 11 }, () => pick(all))]
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    ;[chars[i], chars[j]] = [chars[j], chars[i]]
  }
  const s = chars.join('')
  return `${s.slice(0, 5)}-${s.slice(5, 10)}-${s.slice(10)}`
}

// "Sari Dewi" -> "sari.dewi"
export function usernameFrom(first: string, last: string): string {
  const clean = (s: string) =>
    s
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '')
  return [clean(first), clean(last)].filter(Boolean).join('.')
}
