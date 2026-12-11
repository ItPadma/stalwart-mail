// Date and time helpers for the calendar.
// Events are saved like JSCalendar: a local date-time ("2026-12-11T10:00:00") plus its time zone ("Asia/Jakarta").
// The screen shows everything in the viewer's time zone (their setting, WIB by default).
// Inside this file a "wall time" is a Date whose UTC fields hold the local clock time of some zone;
// that keeps day/hour math free of the browser's own time zone.

export const DEFAULT_ZONE = 'Asia/Jakarta'
export const DAY_MS = 86_400_000
export const WORK_START = 7 // the week view opens scrolled to 07:00
export const WORK_END = 18 // 07:00-18:00 shaded as working hours

// Indonesia first, then every other zone the browser knows
export const ZONE_SHORT: Record<string, string> = { 'Asia/Jakarta': 'WIB', 'Asia/Makassar': 'WITA', 'Asia/Jayapura': 'WIT' }
export function zoneList(): string[] {
  const all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  const top = Object.keys(ZONE_SHORT)
  return [...top, ...all.filter((z) => !top.includes(z))]
}
export const zoneLabel = (z: string) => (ZONE_SHORT[z] ? `${ZONE_SHORT[z]} (${z})` : z.replace(/_/g, ' '))
export const zoneShort = (z: string) => ZONE_SHORT[z] ?? z.split('/').pop()!.replace(/_/g, ' ')
export function deviceZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_ZONE
  } catch {
    return DEFAULT_ZONE
  }
}
export function isZone(z: string) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: z })
    return true
  } catch {
    return false
  }
}

const fmtCache = new Map<string, Intl.DateTimeFormat>()
function parts(utcMs: number, zone: string) {
  let f = fmtCache.get(zone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    fmtCache.set(zone, f)
  }
  const o: Record<string, number> = {}
  for (const p of f.formatToParts(new Date(utcMs))) if (p.type !== 'literal') o[p.type] = Number(p.value)
  return o
}

// A real moment (UTC ms) -> wall time in that zone
export function toWall(utcMs: number, zone: string): Date {
  const p = parts(utcMs, zone)
  return new Date(Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second))
}
// Wall time in that zone -> the real moment (UTC ms). Handles zones with summer time.
export function fromWall(wall: Date, zone: string): number {
  const guess = wall.getTime()
  let utc = guess - (toWall(guess, zone).getTime() - guess)
  utc = guess - (toWall(utc, zone).getTime() - utc)
  return utc
}

// "2026-12-11T10:00:00" <-> wall Date
export function parseLocal(s: string): Date {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})(?:T(\d{2}):?(\d{2})(?::?(\d{2}))?)?/.exec(s)
  if (!m) return new Date(NaN)
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)))
}
const pad = (n: number) => String(n).padStart(2, '0')
export const localString = (w: Date) =>
  `${w.getUTCFullYear()}-${pad(w.getUTCMonth() + 1)}-${pad(w.getUTCDate())}T${pad(w.getUTCHours())}:${pad(w.getUTCMinutes())}:${pad(w.getUTCSeconds())}`
export const dateKey = (w: Date) => `${w.getUTCFullYear()}-${pad(w.getUTCMonth() + 1)}-${pad(w.getUTCDate())}`
export const timeKey = (w: Date) => `${pad(w.getUTCHours())}:${pad(w.getUTCMinutes())}`
export const utcIso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')

// Wall-time arithmetic
export const startOfDay = (w: Date) => new Date(Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate()))
export const addDays = (w: Date, n: number) => new Date(w.getTime() + n * DAY_MS)
export const addMinutes = (w: Date, n: number) => new Date(w.getTime() + n * 60_000)
export function addMonths(w: Date, n: number) {
  const d = new Date(Date.UTC(w.getUTCFullYear(), w.getUTCMonth() + n, 1, w.getUTCHours(), w.getUTCMinutes()))
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
  d.setUTCDate(Math.min(w.getUTCDate(), last))
  return d
}
// Weeks start on Monday
export const startOfWeek = (w: Date) => addDays(startOfDay(w), -((w.getUTCDay() + 6) % 7))
export const startOfMonth = (w: Date) => new Date(Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), 1))
export const sameDay = (a: Date, b: Date) => dateKey(a) === dateKey(b)
export const minutesOfDay = (w: Date) => w.getUTCHours() * 60 + w.getUTCMinutes()

// Today, as a wall date in the viewer's zone
export const nowWall = (zone: string) => toWall(Date.now(), zone)

// ISO 8601 durations used by JSCalendar ("PT1H30M", "P1D")
export function parseDuration(d?: string | null): number {
  if (!d) return 0
  const m = /^(-)?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(d)
  if (!m) return 0
  const ms = ((+(m[2] ?? 0) * 7 + +(m[3] ?? 0)) * 24 * 60 + +(m[4] ?? 0) * 60 + +(m[5] ?? 0)) * 60_000 + +(m[6] ?? 0) * 1000
  return m[1] ? -ms : ms
}
export function toDuration(ms: number): string {
  let mins = Math.max(0, Math.round(ms / 60_000))
  const days = Math.floor(mins / 1440)
  mins -= days * 1440
  const h = Math.floor(mins / 60)
  const m = mins % 60
  if (!h && !m) return days ? `P${days}D` : 'PT0S'
  return `P${days ? `${days}D` : ''}T${h ? `${h}H` : ''}${m ? `${m}M` : ''}`
}

// Labels
const LOCALE = 'en-GB'
const utcFmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(LOCALE, { ...o, timeZone: 'UTC' })
const F = {
  dayName: utcFmt({ weekday: 'short' }),
  dayLong: utcFmt({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
  dayMonth: utcFmt({ day: 'numeric', month: 'short' }),
  monthYear: utcFmt({ month: 'long', year: 'numeric' }),
  full: utcFmt({ weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }),
}
export const fmtDayName = (w: Date) => F.dayName.format(w)
export const fmtDayLong = (w: Date) => F.dayLong.format(w)
export const fmtDayMonth = (w: Date) => F.dayMonth.format(w)
export const fmtMonthYear = (w: Date) => F.monthYear.format(w)
export const fmtFull = (w: Date) => F.full.format(w)
export const fmtTime = (w: Date) => timeKey(w)
export function fmtRange(start: Date, end: Date, allDay: boolean) {
  if (allDay) {
    const last = addDays(end, -1)
    return sameDay(start, last) || last < start ? fmtFull(start) : `${fmtFull(start)} – ${fmtFull(last)}`
  }
  return sameDay(start, end) ? `${fmtFull(start)}, ${fmtTime(start)} – ${fmtTime(end)}` : `${fmtFull(start)} ${fmtTime(start)} – ${fmtFull(end)} ${fmtTime(end)}`
}
