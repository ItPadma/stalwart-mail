// Calendar on Stalwart (JMAP for Calendars), plus the calendar parts of our admin-api.
// Personal calendar = the person's own account; team calendars = shared accounts (e.g. sales@) they are a member of.
import { API_BASE } from '../config'
import { mailAccountId, type Session } from './jmap'
import { addDays, addMonths, fromWall, localString, parseDuration, parseLocal, toWall } from '../utils/calendarTime'

export const CAL = 'urn:ietf:params:jmap:calendars'
const USING = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail', CAL]
type Call = [string, Record<string, unknown>, string]
type Reply = [string, any, string] // eslint-disable-line @typescript-eslint/no-explicit-any

// Own small JMAP sender for calendar calls (always announces the calendar capability)
async function jmap(token: string, session: Session, calls: Call[], _extra?: string[]): Promise<Reply[]> {
  void _extra
  const u = new URL(session.apiUrl, window.location.origin)
  let r: Response
  try {
    r = await fetch(`${API_BASE}${u.pathname}${u.search}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ using: USING, methodCalls: calls }) })
  } catch {
    throw new Error("Can't reach the mail server. Check your internet connection and try again.")
  }
  if (!r.ok) throw new Error(r.status === 429 || r.status === 503 ? 'The server is busy. Please try again in a moment.' : `Calendar failed: ${r.status} ${r.statusText}`)
  const responses = (await r.json()).methodResponses as Reply[]
  const problems: string[] = []
  for (const [name, args] of responses) {
    if (name === 'error') throw new Error(`Calendar error: ${args.type}${args.description ? ` (${args.description})` : ''}`)
    for (const key of ['notCreated', 'notUpdated', 'notDestroyed']) {
      for (const [id, err] of Object.entries((args?.[key] ?? {}) as Record<string, { type?: string; description?: string }>)) {
        problems.push(`${name} "${id}": ${err.type}${err.description ? ` (${err.description})` : ''}`)
      }
    }
  }
  if (problems.length) throw new Error(problems.join(' | '))
  return responses
}
const EXTRA = [CAL]
// Our own fields on an event (JSCalendar vendor properties), kept by Stalwart
export const P = {
  addedBy: 'office.mail:addedBy',
  addedByName: 'office.mail:addedByName',
  changedBy: 'office.mail:changedBy',
  changedByName: 'office.mail:changedByName',
  changedAt: 'office.mail:changedAt',
  lastDate: 'office.mail:lastDate', // the "Last date" chosen in the form (the saved repeat limit is the last repeat that fits)
} as const

export type Participant = {
  '@type'?: 'Participant'
  name?: string
  email?: string
  calendarAddress?: string
  roles?: Record<string, boolean>
  participationStatus?: 'needs-action' | 'accepted' | 'declined' | 'tentative' | 'delegated'
  expectReply?: boolean
}
export type Alert = { '@type'?: 'Alert'; action: 'display' | 'email'; trigger: { '@type'?: 'OffsetTrigger'; offset: string; relativeTo?: 'start' | 'end' } }
export type RecurrenceRule = { '@type'?: 'RecurrenceRule'; frequency: 'daily' | 'weekly' | 'monthly' | 'yearly'; interval?: number; count?: number; until?: string }
export type CalEvent = {
  id: string
  uid?: string
  calendarIds: Record<string, boolean>
  title?: string
  description?: string
  locations?: Record<string, { name?: string }>
  start: string
  timeZone?: string | null
  duration?: string
  showWithoutTime?: boolean
  recurrenceRules?: RecurrenceRule[] | null
  recurrenceOverrides?: Record<string, { excluded?: boolean }> | null
  participants?: Record<string, Participant> | null
  organizerCalendarAddress?: string | null
  alerts?: Record<string, Alert> | null
  status?: string // 'cancelled': the organiser cancelled the meeting (my copy stays until I remove it)
  [key: string]: unknown
}
export type Calendar = { id: string; name: string; color?: string | null; isDefault?: boolean; myRights?: Record<string, boolean> }
export type CalAccount = { id: string; email: string; label: string; personal: boolean }

// One event on the screen (a repeating event gives one per day it happens)
export type Occurrence = {
  key: string
  event: CalEvent
  account: CalAccount
  start: Date // wall time in the viewer's zone
  end: Date
  startUtc: number
  endUtc: number
  allDay: boolean
  recurrenceId: string | null
}

// ---------------------------------------------------------------- accounts
export const hasCalendar = (session: Session) => !!session.capabilities?.[CAL]
export function calendarAccounts(session: Session): CalAccount[] {
  if (!hasCalendar(session)) return []
  const personal = session.primaryAccounts[CAL] ?? mailAccountId(session)
  const out: CalAccount[] = [{ id: personal, email: session.accounts[personal]?.name ?? session.username, label: 'My calendar', personal: true }]
  for (const [id, a] of Object.entries(session.accounts ?? {})) {
    if (id === personal || a.isPersonal || !a.accountCapabilities?.[CAL]) continue
    const local = a.name.split('@')[0].replace(/[._-]+/g, ' ')
    out.push({ id, email: a.name, label: local.charAt(0).toUpperCase() + local.slice(1), personal: false })
  }
  return out
}
export const teamName = (a: CalAccount) => a.email.split('@')[0].toLowerCase()

// ---------------------------------------------------------------- reading
export async function listCalendars(token: string, session: Session, accounts: CalAccount[]) {
  if (!accounts.length) return {} as Record<string, Calendar[]>
  const res = await jmap(token, session, accounts.map((a, i) => ['Calendar/get', { accountId: a.id, ids: null }, `c${i}`] as Call), EXTRA)
  const out: Record<string, Calendar[]> = {}
  accounts.forEach((a, i) => (out[a.id] = (res.find((r) => r[2] === `c${i}`)?.[1]?.list ?? []) as Calendar[]))
  return out
}

// Every event (and repeating series) touching [fromUtc, toUtc), from all given accounts.
// Stalwart's date filter only looks at a series' FIRST date, so repeating events that started earlier
// are found separately: events that started before the end of the range, keeping the series that may
// still be running.
const ACCOUNTS_PER_REQUEST = 3 // 4 calls each; Stalwart allows 16 calls per request
export async function queryEvents(token: string, session: Session, accounts: CalAccount[], fromUtc: number, toUtc: number) {
  if (!accounts.length) return [] as { account: CalAccount; events: CalEvent[] }[]
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const out: { account: CalAccount; events: CalEvent[] }[] = []
  for (let i = 0; i < accounts.length; i += ACCOUNTS_PER_REQUEST) {
    const batch = accounts.slice(i, i + ACCOUNTS_PER_REQUEST)
    const calls = batch.flatMap((a, j): Call[] => [
      ['CalendarEvent/query', { accountId: a.id, filter: { after: iso(fromUtc), before: iso(toUtc) }, limit: 1000 }, `q${j}`],
      ['CalendarEvent/get', { accountId: a.id, '#ids': { resultOf: `q${j}`, name: 'CalendarEvent/query', path: '/ids' } }, `g${j}`],
      // whole events: Stalwart leaves recurrenceRules out when asked for it alone (max 500 per get)
      ['CalendarEvent/query', { accountId: a.id, filter: { before: iso(toUtc) }, limit: 500 }, `r${j}`],
      ['CalendarEvent/get', { accountId: a.id, '#ids': { resultOf: `r${j}`, name: 'CalendarEvent/query', path: '/ids' } }, `s${j}`],
    ])
    const res = await jmap(token, session, calls, EXTRA)
    batch.forEach((a, j) => {
      const events = (res.find((r) => r[2] === `g${j}`)?.[1]?.list ?? []) as CalEvent[]
      out.push({ account: a, events })
      const have = new Set(events.map((e) => e.id))
      const series = ((res.find((r) => r[2] === `s${j}`)?.[1]?.list ?? []) as CalEvent[]).filter((e) => {
        const rule = e.recurrenceRules?.[0]
        if (!rule || have.has(e.id)) return false
        const end = rule.until ? parseLocal(rule.until).getTime() : NaN
        return isNaN(end) || end >= fromUtc - 86_400_000 // ended before this range: skip
      })
      events.push(...series)
    })
  }
  return out
}

// ---------------------------------------------------------------- writing
export async function createEvent(token: string, session: Session, accountId: string, event: Omit<CalEvent, 'id'>, send: boolean) {
  const res = await jmap(token, session, [['CalendarEvent/set', { accountId, sendSchedulingMessages: send, create: { e: event } }, 's']], EXTRA)
  return res[0][1].created.e.id as string
}
export async function updateEvent(token: string, session: Session, accountId: string, id: string, patch: Record<string, unknown>, send: boolean) {
  await jmap(token, session, [['CalendarEvent/set', { accountId, sendSchedulingMessages: send, update: { [id]: patch } }, 's']], EXTRA)
}
export async function destroyEvent(token: string, session: Session, accountId: string, id: string, send: boolean) {
  await jmap(token, session, [['CalendarEvent/set', { accountId, sendSchedulingMessages: send, destroy: [id] }, 's']], EXTRA)
}

// ---------------------------------------------------------------- reading an event
export const isAllDay = (e: CalEvent) => !!e.showWithoutTime
export const locationOf = (e: CalEvent) => Object.values(e.locations ?? {})[0]?.name ?? ''
export const mailOf = (p?: Participant) => (p?.email ?? p?.calendarAddress?.replace(/^mailto:/i, '') ?? '').toLowerCase()
export const guestsOf = (e: CalEvent) => Object.entries(e.participants ?? {}).filter(([, p]) => !p.roles?.owner)
export const organizerOf = (e: CalEvent) => {
  const owner = Object.values(e.participants ?? {}).find((p) => p.roles?.owner)
  const email = mailOf(owner) || (e.organizerCalendarAddress ?? '').replace(/^mailto:/i, '').toLowerCase()
  return email ? { email, name: owner?.name ?? email } : null
}
export const isMeeting = (e: CalEvent) => guestsOf(e).length > 0
// The participant entry for this address (an invitation I received)
export const meIn = (e: CalEvent, email: string) => Object.entries(e.participants ?? {}).find(([, p]) => !p.roles?.owner && mailOf(p) === email.toLowerCase())
export const addedBy = (e: CalEvent) => ({ email: String(e[P.addedBy] ?? ''), name: String(e[P.addedByName] ?? e[P.addedBy] ?? '') })

// ---------------------------------------------------------------- times and repeats
// Start/end of one event in UTC ms. All-day events float: their date is the same in every zone.
function utcOf(local: string, e: CalEvent, viewerZone: string) {
  return fromWall(parseLocal(local), isAllDay(e) ? viewerZone : (e.timeZone ?? viewerZone))
}

const MAX_STEPS = 3000
// All occurrences of an event that touch [fromUtc, toUtc), with times in the viewer's zone
export function occurrences(e: CalEvent, account: CalAccount, fromUtc: number, toUtc: number, viewerZone: string): Occurrence[] {
  const dur = parseDuration(e.duration) || (isAllDay(e) ? 86_400_000 : 0)
  const make = (local: string, recurrenceId: string | null): Occurrence => {
    const startUtc = utcOf(local, e, viewerZone)
    const endUtc = startUtc + dur
    return {
      key: `${account.id}/${e.id}/${recurrenceId ?? ''}`,
      event: e,
      account,
      start: toWall(startUtc, viewerZone),
      end: toWall(endUtc, viewerZone),
      startUtc,
      endUtc,
      allDay: isAllDay(e),
      recurrenceId,
    }
  }
  const touches = (o: Occurrence) => (o.endUtc > fromUtc && o.startUtc < toUtc) || (o.startUtc === o.endUtc && o.startUtc >= fromUtc && o.startUtc < toUtc)
  const rule = e.recurrenceRules?.[0]
  if (!rule) {
    const o = make(e.start, null)
    return touches(o) ? [o] : []
  }
  const out: Occurrence[] = []
  const first = parseLocal(e.start)
  const until = rule.until && !isNaN(parseLocal(rule.until).getTime()) ? parseLocal(rule.until).getTime() : Infinity
  const step = Math.max(1, rule.interval ?? 1)
  for (let i = 0, n = 0; i < MAX_STEPS; i++) {
    const wall = rule.frequency === 'daily' ? addDays(first, i * step)
      : rule.frequency === 'weekly' ? addDays(first, i * 7 * step)
      : rule.frequency === 'monthly' ? addMonths(first, i * step)
      : addMonths(first, i * 12 * step)
    if (wall.getTime() > until) break
    if (rule.count && n >= rule.count) break
    n++
    const local = localString(wall)
    if (e.recurrenceOverrides?.[local]?.excluded) continue
    const o = make(local, local)
    if (o.startUtc >= toUtc) break
    if (touches(o)) out.push(o)
  }
  return out
}


// ---------------------------------------------------------------- admin-api (holidays, team switches, my settings)
export type Holiday = { date: string; name: string; kind: 'national' | 'cuti' }
async function api<T>(token: string, path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${API_BASE}/admin-api${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...init?.headers } })
  const body = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(body.error ?? `Admin service: ${r.status}`)
  return body as T
}
export const calendarApi = {
  settings: (token: string) => api<{ timeZone: string }>(token, '/account/settings'),
  setTimeZone: (token: string, timeZone: string) => api<{ ok: true }>(token, '/account/time-zone', { method: 'PUT', body: JSON.stringify({ timeZone }) }),
  holidays: (token: string, from: string, to: string) => api<Holiday[]>(token, `/calendar/holidays?from=${from}&to=${to}`),
  teamsOff: (token: string) => api<{ off: string[] }>(token, '/calendar/teams'),
  // Someone changed or deleted a team event another member added: email that member
  notifyChange: (token: string, body: { team: string; to: string; title: string; action: 'changed' | 'deleted'; when: string; detail?: string }) =>
    api<{ ok: true }>(token, '/calendar/notify-change', { method: 'POST', body: JSON.stringify(body) }),
  // Our own short emails to guests inside the company (invited / changed / cancelled), or my answer to the organiser
  notifyInvite: (token: string, body: { uid: string; invited?: string[]; updated?: string[]; cancelled?: string[]; replyTo?: string; answer?: 'accepted' | 'declined' | 'tentative' }) =>
    api<{ ok: true }>(token, '/calendar/notify-invite', { method: 'POST', body: JSON.stringify(body) }),
}

