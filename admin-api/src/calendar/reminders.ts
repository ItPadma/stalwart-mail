// Email reminders for calendar events, sent by admin-api in our own simple design
// (Stalwart's own reminder emails are switched off: their template can't be changed on the free edition).
//
// Every 2 minutes: for every mailbox (people and team calendars), read the events of the next day,
// work out when each email reminder is due ("15 minutes before"), and send the ones that became due
// since the last round. Each reminder is sent once (remembered in /data/reminders-sent.json).
// A reminder more than 15 minutes late (admin-api was down) is skipped rather than sent late.
import { cfg } from '../config.js'
import { kc } from '../keycloak.js'
import { sendSystemMail } from '../security.js'
import { calendarCall, listAccounts } from '../stalwart.js'
import { DEFAULT_ZONE, readData, writeData, zoneOf } from './store.js'

const EVERY_MS = 120_000
const LATE_MS = 15 * 60_000
const LOOKAHEAD_MS = 26 * 3_600_000
const PER_REQUEST = 3 // accounts per JMAP request (4 calls each; Stalwart allows 16 calls)
const SENT_FILE = 'reminders-sent.json'
const LEFT_PREFIX = 'left-'

export type Participant = { name?: string; email?: string; calendarAddress?: string; roles?: Record<string, boolean>; participationStatus?: string }
type Alert = { action?: string; trigger?: { offset?: string; relativeTo?: string } }
export type Ev = {
  id: string
  title?: string
  description?: string
  start: string
  timeZone?: string | null
  duration?: string
  showWithoutTime?: boolean
  locations?: Record<string, { name?: string }>
  recurrenceRules?: { frequency: string; interval?: number; count?: number; until?: string }[] | null
  recurrenceOverrides?: Record<string, { excluded?: boolean }> | null
  participants?: Record<string, Participant> | null
  alerts?: Record<string, Alert> | null
  status?: string // 'cancelled': the organiser cancelled it (a guest's copy stays until removed)
  uid?: string
  organizerCalendarAddress?: string
}

// ---------------------------------------------------------------- time helpers (same rules as the web app)
const fmts = new Map<string, Intl.DateTimeFormat>()
export function wall(utc: number, zone: string) {
  let f = fmts.get(zone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    fmts.set(zone, f)
  }
  const p: Record<string, number> = {}
  for (const x of f.formatToParts(new Date(utc))) if (x.type !== 'literal') p[x.type] = Number(x.value)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second)
}
export function fromWall(w: number, zone: string) {
  let utc = w - (wall(w, zone) - w)
  utc = w - (wall(utc, zone) - utc)
  return utc
}
export function parseLocal(s: string) {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})(?:T(\d{2}):?(\d{2})(?::?(\d{2}))?)?/.exec(s)
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)) : NaN
}
export function duration(d?: string | null) {
  const m = d ? /^(-)?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(d) : null
  if (!m) return 0
  const ms = ((+(m[2] ?? 0) * 7 + +(m[3] ?? 0)) * 1440 + +(m[4] ?? 0) * 60 + +(m[5] ?? 0)) * 60_000 + +(m[6] ?? 0) * 1000
  return m[1] ? -ms : ms
}
function addMonths(w: number, n: number) {
  const d = new Date(w)
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1, d.getUTCHours(), d.getUTCMinutes()))
  t.setUTCDate(Math.min(d.getUTCDate(), new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate()))
  return t.getTime()
}
const pad = (n: number) => String(n).padStart(2, '0')
const localString = (w: number) => {
  const d = new Date(w)
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
}

// Start times (UTC) of an event between from and to (repeats expanded like the web app)
function starts(e: Ev, from: number, to: number): number[] {
  const zone = e.showWithoutTime ? DEFAULT_ZONE : (e.timeZone ?? DEFAULT_ZONE)
  const first = parseLocal(e.start)
  if (isNaN(first)) return []
  const rule = e.recurrenceRules?.[0]
  if (!rule) {
    const s = fromWall(first, zone)
    return s >= from && s < to ? [s] : []
  }
  const out: number[] = []
  const until = rule.until ? parseLocal(rule.until) : Infinity
  const step = Math.max(1, rule.interval ?? 1)
  for (let i = 0, n = 0; i < 3000; i++) {
    const w = rule.frequency === 'daily' ? first + i * step * 86_400_000
      : rule.frequency === 'weekly' ? first + i * 7 * step * 86_400_000
      : rule.frequency === 'monthly' ? addMonths(first, i * step)
      : addMonths(first, i * 12 * step)
    if (w > until || (rule.count && n >= rule.count)) break
    n++
    if (e.recurrenceOverrides?.[localString(w)]?.excluded) continue
    const s = fromWall(w, zone)
    if (s >= to) break
    if (s >= from) out.push(s)
  }
  return out
}

// ---------------------------------------------------------------- who gets it, in which time zone
const zoneCache = new Map<string, { at: number; zone: string }>()
export async function zoneForEmail(email: string) {
  const hit = zoneCache.get(email)
  if (hit && Date.now() - hit.at < 600_000) return hit.zone
  let zone = DEFAULT_ZONE
  try {
    const client = await kc()
    const u = (await client.users.find({ email, exact: true }))[0]
    if (u?.id) zone = await zoneOf(u.id)
  } catch {
    /* WIB */
  }
  zoneCache.set(email, { at: Date.now(), zone })
  return zone
}
export function whenText(startUtc: number, e: Ev, zone: string) {
  if (e.showWithoutTime) {
    return new Intl.DateTimeFormat('en-GB', { timeZone: DEFAULT_ZONE, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(startUtc)) + ' (all day)'
  }
  const end = startUtc + duration(e.duration)
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(startUtc))
  const t = (ms: number) => new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms))
  const short: Record<string, string> = { 'Asia/Jakarta': 'WIB', 'Asia/Makassar': 'WITA', 'Asia/Jayapura': 'WIT' }
  return `${day}, ${t(startUtc)} – ${t(end)} ${short[zone] ?? zone}`
}

// ---------------------------------------------------------------- one round
let running = false
async function round() {
  if (running) return
  running = true
  try {
    const now = Date.now()
    const sent = await readData<Record<string, number>>(SENT_FILE, {})
    for (const [k, at] of Object.entries(sent)) if (now - at > 3 * 86_400_000) delete sent[k] // forget after 3 days
    let changed = false

    const accounts = (await listAccounts()).filter((a) => !a.name.startsWith(LEFT_PREFIX))
    const after = new Date(now - 2 * 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z')
    const before = new Date(now + LOOKAHEAD_MS).toISOString().replace(/\.\d{3}Z$/, 'Z')
    for (let i = 0; i < accounts.length; i += PER_REQUEST) {
      const batch = accounts.slice(i, i + PER_REQUEST)
      let res: [string, { list?: Ev[] } & Record<string, unknown>, string][]
      try {
        res = await calendarCall(
          batch.flatMap((a, j): [string, Record<string, unknown>, string][] => [
            ['CalendarEvent/query', { accountId: a.id, filter: { after, before }, limit: 500 }, `q${j}`],
            ['CalendarEvent/get', { accountId: a.id, '#ids': { resultOf: `q${j}`, name: 'CalendarEvent/query', path: '/ids' } }, `g${j}`],
            // repeating events that started earlier (Stalwart's date filter only sees their first date)
            // whole events: Stalwart leaves recurrenceRules out when asked for it alone (max 500 per get)
            ['CalendarEvent/query', { accountId: a.id, filter: { before }, limit: 500 }, `r${j}`],
            ['CalendarEvent/get', { accountId: a.id, '#ids': { resultOf: `r${j}`, name: 'CalendarEvent/query', path: '/ids' } }, `s${j}`],
          ]),
        )
        batch.forEach((_a, j) => {
          const g = res.find((r) => r[2] === `g${j}`)
          if (!g) return
          const have = new Set((g[1].list ?? []).map((e) => e.id))
          const series = (res.find((r) => r[2] === `s${j}`)?.[1]?.list ?? []).filter(
            (e) => e.recurrenceRules?.length && !have.has(e.id) && !(parseLocal(e.recurrenceRules[0].until ?? '') < now - 2 * 86_400_000),
          )
          g[1].list = [...(g[1].list ?? []), ...series]
        })
      } catch (e) {
        console.error('calendar reminders: read failed:', e instanceof Error ? e.message : e)
        continue
      }
      for (const [j, a] of batch.entries()) {
        const list = res.find((r) => r[0] === 'CalendarEvent/get' && r[2] === `g${j}`)?.[1]?.list ?? []
        const to = `${a.name}@${cfg.mailDomain}`.toLowerCase()
        for (const e of list) {
          if (e.status === 'cancelled') continue // cancelled meeting: no reminder
          const mailAlerts = Object.entries(e.alerts ?? {}).filter(([, al]) => al.action === 'email')
          if (!mailAlerts.length) continue
          // an invitation I declined: no reminder
          const mine = Object.values(e.participants ?? {}).find((p) => !p.roles?.owner && (p.email ?? p.calendarAddress?.replace(/^mailto:/i, '') ?? '').toLowerCase() === to)
          if (mine?.participationStatus === 'declined') continue
          for (const s of starts(e, now - 2 * 3_600_000, now + LOOKAHEAD_MS)) {
            for (const [alertId, al] of mailAlerts) {
              const due = (al.trigger?.relativeTo === 'end' ? s + duration(e.duration) : s) + duration(al.trigger?.offset)
              if (due > now || now - due > LATE_MS) continue
              const key = `${a.id}/${e.id}/${s}/${alertId}`
              if (sent[key]) continue
              sent[key] = now
              changed = true
              const zone = await zoneForEmail(to)
              const when = whenText(s, e, zone)
              const place = Object.values(e.locations ?? {})[0]?.name
              const lines = [
                `Reminder: ${e.title || '(no title)'}`,
                '',
                `When: ${when}`,
                ...(place ? [`Where: ${place}`] : []),
                ...(e.description ? ['', e.description.slice(0, 1000)] : []),
                '',
                `Open the calendar: ${cfg.webUrl}/calendar`,
              ]
              const startsIn = Math.max(0, Math.round((s - now) / 60_000))
              try {
                await sendSystemMail(to, `Reminder: ${e.title || 'event'}${e.showWithoutTime ? ' today' : ` in ${startsIn} min`}`, lines.join('\n'), 'Calendar')
              } catch (err) {
                delete sent[key] // try again next round
                console.error(`calendar reminders: send to ${to} failed:`, err instanceof Error ? err.message : err)
              }
            }
          }
        }
      }
    }
    if (changed) await writeData(SENT_FILE, sent)
  } catch (e) {
    console.error('calendar reminders:', e instanceof Error ? e.message : e)
  } finally {
    running = false
  }
}

export function startCalendarReminders() {
  setTimeout(() => void round(), 30_000)
  setInterval(() => void round(), EVERY_MS)
}
