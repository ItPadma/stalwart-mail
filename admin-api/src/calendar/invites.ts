// Calendar emails between our own staff, in our own short design.
//
// Stalwart sends its own invitation / update / cancellation / answer emails (its template can't be changed
// on the free edition). Two parts replace them for people inside the company:
//   1. A mail rule (Sieve) on every mailbox moves Stalwart's calendar emails that come from our own domain
//      into a folder "Calendar updates" (hidden in the web app), marked read; admin-api empties that folder
//      every 5 minutes. Not deleted by the rule itself: Stalwart updates the calendar while it stores the
//      email, so a deleted email meant no invitation in the calendar (tested Dec 2026); moved, it all works. Outlook's own invitations are not touched: they are not marked
//      "Auto-Submitted: auto-generated". External guests are not touched: they still get Stalwart's email
//      with the .ics, which Gmail and Outlook need.
//   2. After a change in the web app, it tells admin-api (POST /calendar/notify-invite) and admin-api
//      sends each guest (or the organiser, for an answer) a short email with an "Open invitation" link.
//      admin-api reads the guest's own copy of the event first, so the email shows what is really in
//      their calendar, in their own time zone.
//
// Answers to a TEAM meeting (organised as a shared account, e.g. sales@): Stalwart does not pass a guest's
// answer to the team's copy (tested Dec 2026). admin-api writes it there itself, after checking the guest's
// own copy carries that answer. Only for answers given in the web app (Outlook/phone answers don't reach it).
//
// The same round also renames Stalwart's default calendar "Stalwart Calendar" to "Calendar".
import type { Admin } from '../auth.js'
import { cfg } from '../config.js'
import { sendSystemMail } from '../security.js'
import { jmapCall, listAccounts, uploadText } from '../stalwart.js'
import { DEFAULT_ZONE, teamsOf } from './store.js'
import { fromWall, parseLocal, wall, whenText, zoneForEmail, type Ev, type Participant } from './reminders.js'

const CORE = 'urn:ietf:params:jmap:core'
const SIEVE = 'urn:ietf:params:jmap:sieve'
const CAL = 'urn:ietf:params:jmap:calendars'
const LEFT_PREFIX = 'left-'

// ---------------------------------------------------------------- 1. the mail rule + calendar name
const RULE = 'office-calendar-mail-v2'
const OLD_RULES = ['calendar-mail-test', 'office-calendar-mail-v1'] // the test rule, and v1 (discard: broke invitations)
export const UPDATES_FOLDER = 'Calendar updates'
const ruleText = () => `require ["fileinto", "mailbox", "mime", "imap4flags"];
# Office mail (admin-api): Stalwart's own calendar emails between our staff go to "${UPDATES_FOLDER}"
# (read, hidden in the web app, emptied by admin-api); admin-api sends short ones instead.
if allof (address :domain :is "from" "${cfg.mailDomain}",
          header :contains "Auto-Submitted" "auto-generated",
          header :mime :anychild :contains "Content-Type" "text/calendar") {
  fileinto :create :flags "\\\\Seen" "${UPDATES_FOLDER}";
  stop;
}
`

type Script = { id: string; name: string; isActive?: boolean }
async function ensureRule(accountId: string, name: string) {
  const res = await jmapCall([['SieveScript/get', { accountId, ids: null }, 'g']], [CORE, SIEVE])
  const list = (res[0][1].list ?? []) as Script[]
  if (list.some((s) => s.name === RULE && s.isActive)) return 'ok'
  const foreign = list.filter((s) => s.isActive && s.name !== RULE && !OLD_RULES.includes(s.name))
  if (foreign.length) {
    console.error(`calendar mail rule: ${name} has its own mail rule (${foreign.map((s) => s.name).join(', ')}); left alone`)
    return 'skipped'
  }
  const old = list.filter((s) => s.name === RULE || OLD_RULES.includes(s.name))
  if (old.some((s) => s.isActive)) await jmapCall([['SieveScript/set', { accountId, onSuccessDeactivateScript: true }, 'd']], [CORE, SIEVE])
  if (old.length) await jmapCall([['SieveScript/set', { accountId, destroy: old.map((s) => s.id) }, 'x']], [CORE, SIEVE])
  const blobId = await uploadText(accountId, ruleText(), 'application/sieve')
  await jmapCall([['SieveScript/set', { accountId, create: { r: { name: RULE, blobId } }, onSuccessActivateScript: '#r' }, 'c']], [CORE, SIEVE])
  return 'added'
}

async function renameCalendar(accountId: string) {
  const res = await jmapCall([['Calendar/get', { accountId, ids: null, properties: ['name'] }, 'g']], [CORE, CAL])
  // Stalwart names it "Stalwart Calendar (ani@…)"
  const stalwart = ((res[0][1].list ?? []) as { id: string; name?: string }[]).filter((c) => (c.name ?? '').startsWith('Stalwart Calendar'))
  if (!stalwart.length) return false
  await jmapCall([['Calendar/set', { accountId, update: Object.fromEntries(stalwart.map((c) => [c.id, { name: 'Calendar' }])) }, 's']], [CORE, CAL])
  return true
}

// Every account once after start, then new accounts every 15 minutes; everyone again every 12 hours
const done = new Set<string>()
let lastFull = 0
let sweeping = false
async function sweep() {
  if (sweeping) return
  sweeping = true
  try {
    if (Date.now() - lastFull > 12 * 3_600_000) {
      done.clear()
      lastFull = Date.now()
    }
    let added = 0
    let renamed = 0
    for (const a of await listAccounts()) {
      if (done.has(a.id) || a.name.startsWith(LEFT_PREFIX)) continue
      try {
        if ((await ensureRule(a.id, a.name)) === 'added') added++
        if (await renameCalendar(a.id)) renamed++
        done.add(a.id)
      } catch (e) {
        console.error(`calendar setup for ${a.name}:`, e instanceof Error ? e.message : e)
      }
    }
    if (added || renamed) console.log(`calendar setup: mail rule added to ${added} mailbox(es), ${renamed} calendar(s) renamed`)
  } catch (e) {
    console.error('calendar setup:', e instanceof Error ? e.message : e)
  } finally {
    sweeping = false
  }
}
// Empty "Calendar updates": only Stalwart's calendar emails (auto-generated) older than a minute,
// so anything a person moved there by hand stays
const MAIL = 'urn:ietf:params:jmap:mail'
let purging = false
async function purge() {
  if (purging) return
  purging = true
  let removed = 0
  try {
    const before = new Date(Date.now() - 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z')
    for (const a of await listAccounts()) {
      if (a.name.startsWith(LEFT_PREFIX)) continue
      try {
        const box = await jmapCall([['Mailbox/query', { accountId: a.id, filter: { name: UPDATES_FOLDER } }, 'm']], [CORE, MAIL])
        const id = (box[0][1].ids as string[] | undefined)?.[0]
        if (!id) continue
        const res = await jmapCall(
          [
            ['Email/query', { accountId: a.id, filter: { operator: 'AND', conditions: [{ inMailbox: id }, { header: ['Auto-Submitted', 'auto-generated'] }, { before }] }, limit: 200 }, 'q'],
            ['Email/set', { accountId: a.id, '#destroy': { resultOf: 'q', name: 'Email/query', path: '/ids' } }, 'x'],
          ],
          [CORE, MAIL],
        )
        removed += ((res[1][1].destroyed as string[] | undefined) ?? []).length
      } catch (e) {
        console.error(`calendar updates folder of ${a.name}:`, e instanceof Error ? e.message : e)
      }
    }
    if (removed) console.log(`calendar updates: ${removed} Stalwart calendar email(s) removed`)
  } catch (e) {
    console.error('calendar updates:', e instanceof Error ? e.message : e)
  } finally {
    purging = false
  }
}

export function startCalendarSetup() {
  setTimeout(() => void sweep(), 20_000)
  setInterval(() => void sweep(), 15 * 60_000)
  setTimeout(() => void purge(), 90_000)
  setInterval(() => void purge(), 5 * 60_000)
}

// ---------------------------------------------------------------- 2. our emails
export type Notice = { uid: string; invited: string[]; updated: string[]; cancelled: string[]; replyTo?: string; answer?: 'accepted' | 'declined' | 'tentative' }

const mailOf = (p?: Participant) => (p?.email ?? p?.calendarAddress?.replace(/^mailto:/i, '') ?? '').toLowerCase()
const organiserOf = (e: Ev) => {
  const owner = Object.values(e.participants ?? {}).find((p) => p.roles?.owner)
  return { email: mailOf(owner) || (e.organizerCalendarAddress ?? '').replace(/^mailto:/i, '').toLowerCase(), name: owner?.name ?? '' }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// The copy of the event (by uid) in one mailbox; Stalwart delivers it to guests right away, but allow a few seconds
async function copyIn(accountId: string, uid: string, ok: (e: Ev) => boolean, tries = 5): Promise<Ev | null> {
  for (let i = 0; i < tries; i++) {
    let list: Ev[] = []
    try {
      const res = await jmapCall(
        [
          ['CalendarEvent/query', { accountId, filter: { uid }, limit: 5 }, 'q'],
          ['CalendarEvent/get', { accountId, '#ids': { resultOf: 'q', name: 'CalendarEvent/query', path: '/ids' } }, 'g'],
        ],
        [CORE, CAL],
      )
      list = res[1][1].list ?? []
    } catch {
      // no uid filter on this Stalwart version: read all and look
      const res = await jmapCall(
        [
          ['CalendarEvent/query', { accountId, limit: 500 }, 'q'],
          ['CalendarEvent/get', { accountId, '#ids': { resultOf: 'q', name: 'CalendarEvent/query', path: '/ids' } }, 'g'],
        ],
        [CORE, CAL],
      )
      list = ((res[1][1].list ?? []) as Ev[]).filter((e) => e.uid === uid)
    }
    const hit = list.find(ok)
    if (hit) return hit
    if (i < tries - 1) await sleep(1500)
  }
  return null
}

function firstStart(e: Ev) {
  const zone = e.showWithoutTime ? DEFAULT_ZONE : (e.timeZone ?? DEFAULT_ZONE)
  return fromWall(parseLocal(e.start), zone)
}
function repeatText(e: Ev) {
  const r = e.recurrenceRules?.[0]
  if (!r) return ''
  const n = Math.max(1, r.interval ?? 1)
  const unit = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[r.frequency] ?? r.frequency
  const every = n === 1 ? `every ${unit}` : `every ${n} ${unit}s`
  const end = r.until ? `, until ${new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(parseLocal(r.until)))}` : r.count ? `, ${r.count} times` : ''
  return `Repeats ${every}${end}`
}
async function details(e: Ev, to: string) {
  const zone = await zoneForEmail(to)
  const s = firstStart(e)
  const w = new Date(wall(s, e.showWithoutTime ? DEFAULT_ZONE : zone))
  const date = w.toISOString().slice(0, 10)
  const short = e.showWithoutTime
    ? new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).format(w)
    : `${new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(w)}`
  const place = Object.values(e.locations ?? {})[0]?.name
  const lines = [
    `    ${e.title || '(no title)'}`,
    `    When: ${whenText(s, e, zone)}`,
    ...(repeatText(e) ? [`    ${repeatText(e)}`] : []),
    ...(place ? [`    Where: ${place}`] : []),
  ]
  const link = `${cfg.webUrl}/calendar?event=${encodeURIComponent(e.uid ?? '')}&date=${date}`
  return { lines, link, short }
}

// Organised by me, or by a team (shared account) I am a member of
async function mayOrganise(me: Admin, organiser: string) {
  if (organiser === me.email.toLowerCase()) return true
  const [local, domain] = organiser.split('@')
  if (domain !== cfg.mailDomain.toLowerCase()) return false
  return (await teamsOf(me.id).catch(() => [] as string[])).includes(local)
}

export async function handleNotice(me: Admin, n: Notice) {
  const domain = `@${cfg.mailDomain.toLowerCase()}`
  const accounts = new Map((await listAccounts()).filter((a) => !a.name.startsWith(LEFT_PREFIX)).map((a) => [`${a.name.toLowerCase()}${domain}`, a.id]))
  const myEmail = me.email.toLowerCase()
  const who = me.name || me.email

  const jobs: { to: string; kind: 'invited' | 'updated' | 'cancelled' }[] = [
    ...n.invited.map((to) => ({ to, kind: 'invited' as const })),
    ...n.updated.map((to) => ({ to, kind: 'updated' as const })),
    ...n.cancelled.map((to) => ({ to, kind: 'cancelled' as const })),
  ]
  for (const job of jobs) {
    const to = job.to.toLowerCase()
    const acc = accounts.get(to)
    if (!acc || to === myEmail) continue // outside the company (Stalwart emails them) or myself
    try {
      const e = await copyIn(acc, n.uid, (x) => (job.kind === 'cancelled' ? x.status === 'cancelled' : x.status !== 'cancelled'))
      if (!e) {
        console.error(`calendar email: no ${job.kind === 'cancelled' ? 'cancelled ' : ''}copy of ${n.uid} for ${to}; not sent`)
        continue
      }
      const org = organiserOf(e)
      if (!(await mayOrganise(me, org.email))) {
        console.error(`calendar email: ${myEmail} is not the organiser of ${n.uid} (${org.email}); not sent`)
        continue
      }
      const by = org.email === myEmail ? who : `${who} (${org.name || org.email.split('@')[0]})`
      const d = await details(e, to)
      const text = {
        invited: { subject: `Invitation: ${e.title || 'meeting'} · ${d.short}`, top: `${by} invited you to a meeting.`, end: 'Open the invitation to accept or decline:' },
        updated: { subject: `Changed: ${e.title || 'meeting'} · ${d.short}`, top: `${by} changed a meeting you are invited to.`, end: 'Open it to see the details or change your answer:' },
        cancelled: { subject: `Cancelled: ${e.title || 'meeting'} · ${d.short}`, top: `${by} cancelled this meeting.`, end: 'It is marked as cancelled in your calendar, where you can remove it:' },
      }[job.kind]
      await sendSystemMail(to, text.subject, [text.top, '', ...d.lines, '', text.end, d.link].join('\n'), 'Calendar')
    } catch (err) {
      console.error(`calendar email to ${to}:`, err instanceof Error ? err.message : err)
    }
  }

  // My answer to an invitation: tell the organiser (a person, or a team's shared inbox)
  if (n.replyTo && n.answer) {
    const to = n.replyTo.toLowerCase()
    const acc = accounts.get(to)
    if (!acc || to === myEmail) return
    try {
      const mine = (x: Ev) => Object.entries(x.participants ?? {}).find(([, p]) => !p.roles?.owner && mailOf(p) === myEmail)
      // 1. my own copy must really carry this answer (nobody can send an answer they didn't give)
      const myAcc = accounts.get(myEmail)
      const own = myAcc ? await copyIn(myAcc, n.uid, (x) => mine(x)?.[1].participationStatus === n.answer) : null
      if (!own) return console.error(`calendar email: ${myEmail}'s own copy of ${n.uid} does not say ${n.answer}; not sent`)
      // 2. the organiser's copy: Stalwart updates it for a person, but not for a team (shared account),
      //    so after a short wait admin-api writes the answer there itself
      let e = await copyIn(acc, n.uid, (x) => mine(x)?.[1].participationStatus === n.answer, 3)
      if (!e) {
        const copy = await copyIn(acc, n.uid, (x) => !!mine(x), 2)
        const key = copy && mine(copy)?.[0]
        if (!copy || !key) return console.error(`calendar email: ${myEmail} is not a guest in ${to}'s copy of ${n.uid}; not sent`)
        await jmapCall(
          [['CalendarEvent/set', { accountId: acc, sendSchedulingMessages: false, update: { [copy.id]: { [`participants/${key}/participationStatus`]: n.answer } } }, 's']],
          [CORE, CAL],
        )
        copy.participants![key].participationStatus = n.answer
        e = copy
      }
      const status = n.answer
      const word = { accepted: 'accepted', declined: 'declined', tentative: 'answered Maybe to' }[status]
      const head = { accepted: 'Accepted', declined: 'Declined', tentative: 'Maybe' }[status]
      const guests = Object.values(e.participants ?? {}).filter((p) => !p.roles?.owner)
      const count = (st: string) => guests.filter((p) => (p.participationStatus ?? 'needs-action') === st).length
      const summary = [
        count('accepted') && `${count('accepted')} accepted`,
        count('tentative') && `${count('tentative')} maybe`,
        count('declined') && `${count('declined')} declined`,
        count('needs-action') && `${count('needs-action')} no answer yet`,
      ].filter(Boolean).join(', ')
      const d = await details(e, to)
      await sendSystemMail(
        to,
        `${head}: ${e.title || 'meeting'} · ${who}`,
        [`${who} ${word} your meeting.`, '', ...d.lines, `    Guests: ${summary}`, '', 'Open the meeting:', d.link].join('\n'),
        'Calendar',
      )
    } catch (err) {
      console.error(`calendar answer email to ${to}:`, err instanceof Error ? err.message : err)
    }
  }
}
