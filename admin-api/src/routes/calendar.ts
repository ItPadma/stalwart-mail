import { Router } from 'express'
import { z } from 'zod'
import { audit } from '../audit.js'
import { requireRole, type Admin } from '../auth.js'
import { cfg, ROLES } from '../config.js'
import { readHolidays, readTeamsOff, teamsOf, writeData, type HolidayItem } from '../calendar/store.js'
import { allow, sendSystemMail } from '../security.js'
import { handleNotice } from '../calendar/invites.js'

// Calendar parts that are not in Stalwart:
//   GET  /calendar/holidays?from=YYYY-MM-DD&to=YYYY-MM-DD  -> holidays for ME (national + the cuti bersama that apply to me)
//   GET  /calendar/teams                                   -> team calendars switched off
//   POST /calendar/notify-change                           -> email the member who added a team event I changed/deleted
//   POST /calendar/notify-invite                           -> our own invitation / change / cancel / answer emails (staff only)
//   GET  /calendar/admin/holidays?year=2027                -> the full list (helpdesk and up)
//   PUT  /calendar/admin/holidays/:year { items }          -> save (admins)
//   PUT  /calendar/admin/teams/:name { enabled }           -> team calendar on/off (admins)
export const calendar = Router()
const me = (res: { locals: Record<string, unknown> }) => res.locals.admin as Admin
const ADMINS = [ROLES.superAdmin, ROLES.admin]
const VIEW = [ROLES.superAdmin, ROLES.admin, ROLES.helpdesk]
const DATE = /^\d{4}-\d{2}-\d{2}$/

calendar.get('/holidays', async (req, res) => {
  const from = String(req.query.from ?? '')
  const to = String(req.query.to ?? '')
  if (!DATE.test(from) || !DATE.test(to) || to < from) return res.status(400).json({ error: 'from and to must be dates (YYYY-MM-DD)' })
  const file = await readHolidays()
  const years = new Set([from.slice(0, 4), to.slice(0, 4)])
  const items = [...years].flatMap((y) => file.years[y] ?? []).filter((h) => h.date >= from && h.date <= to)
  let teams: string[] | null = null
  const email = me(res).email.toLowerCase()
  const out: { date: string; name: string; kind: 'national' | 'cuti' }[] = []
  for (const h of items) {
    if (h.kind === 'cuti') {
      if (!h.follow) continue
      if (!h.everyone) {
        if (!h.people.includes(email)) {
          teams ??= await teamsOf(me(res).id).catch(() => [])
          if (!h.teams.some((t) => teams!.includes(t))) continue
        }
      }
    }
    out.push({ date: h.date, name: h.name, kind: h.kind })
  }
  res.json(out.sort((a, b) => a.date.localeCompare(b.date)))
})

calendar.get('/teams', async (_req, res) => {
  res.json({ off: await readTeamsOff() })
})

const Notify = z.object({
  team: z.string().trim().toLowerCase().email(),
  to: z.string().trim().toLowerCase().email(),
  title: z.string().trim().max(200),
  action: z.enum(['changed', 'deleted']),
  when: z.string().trim().max(200),
  detail: z.string().trim().max(500).optional(),
})
calendar.post('/notify-change', async (req, res) => {
  const body = Notify.safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: 'Invalid request' })
  const b = body.data
  const domain = `@${cfg.mailDomain}`
  if (!b.to.endsWith(domain) || !b.team.endsWith(domain)) return res.status(400).json({ error: 'Only for addresses of this company' })
  if (b.to === me(res).email.toLowerCase()) return res.json({ ok: true }) // my own event: nothing to tell
  // only a member of that team may send this
  const team = b.team.slice(0, -domain.length)
  const mine = await teamsOf(me(res).id).catch(() => [] as string[])
  if (!mine.includes(team)) return res.status(403).json({ error: 'You are not a member of this team.' })
  if (!allow(`cal-notify:${me(res).id}`, 30, 3600_000)) return res.status(429).json({ error: 'Too many notices this hour.' })
  const who = me(res).name || me(res).email
  const lines = [
    `${who} (${me(res).email}) ${b.action} an event you added to the ${team} team calendar:`,
    '',
    `    ${b.title || '(no title)'}`,
    `    ${b.when}`,
    '',
    b.action === 'deleted' ? 'It is no longer in the team calendar.' : 'Open the calendar to see the new details.',
    '',
    `${cfg.webUrl}/calendar`,
  ]
  try {
    await sendSystemMail(b.to, `${who} ${b.action} "${b.title || 'an event'}" in the ${team} calendar`, lines.join('\n'))
  } catch (e) {
    return res.status(502).json({ error: `The notice could not be sent: ${e instanceof Error ? e.message : String(e)}` })
  }
  res.json({ ok: true })
})

// After a meeting change in the web app: short emails to the guests inside the company (Stalwart's own are
// dropped by a mail rule, see calendar/invites.ts). Answered at once; the emails go out in the background.
const Emails = z.array(z.string().trim().toLowerCase().email()).max(300).default([])
const InviteNotice = z.object({
  uid: z.string().trim().min(1).max(300),
  invited: Emails,
  updated: Emails,
  cancelled: Emails,
  replyTo: z.string().trim().toLowerCase().email().optional(),
  answer: z.enum(['accepted', 'declined', 'tentative']).optional(),
})
calendar.post('/notify-invite', async (req, res) => {
  const body = InviteNotice.safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: 'Invalid request' })
  const n = body.data
  const count = n.invited.length + n.updated.length + n.cancelled.length + (n.replyTo ? 1 : 0)
  if (!count) return res.json({ ok: true })
  if (!allow(`cal-invite:${me(res).id}`, 500, 3600_000)) return res.status(429).json({ error: 'Too many calendar emails this hour.' })
  const who = me(res)
  void handleNotice(who, n).catch((e) => console.error('calendar emails:', e instanceof Error ? e.message : e))
  res.status(202).json({ ok: true })
})

// ---------------------------------------------------------------- admin
calendar.get('/admin/holidays', requireRole(...VIEW), async (req, res) => {
  const year = String(req.query.year ?? '')
  if (!/^\d{4}$/.test(year)) return res.status(400).json({ error: 'year must be like 2027' })
  const file = await readHolidays()
  res.json({ year, items: (file.years[year] ?? []).sort((a, b) => a.date.localeCompare(b.date)), years: Object.keys(file.years).sort() })
})

const Item = z.object({
  id: z.string().trim().min(1).max(40),
  date: z.string().regex(DATE),
  name: z.string().trim().min(1).max(120),
  kind: z.enum(['national', 'cuti']),
  follow: z.boolean().default(true),
  everyone: z.boolean().default(true),
  teams: z.array(z.string().trim().toLowerCase().max(64)).max(200).default([]),
  people: z.array(z.string().trim().toLowerCase().email()).max(2000).default([]),
  moves: z.boolean().default(false),
})
calendar.put('/admin/holidays/:year', requireRole(...ADMINS), async (req, res) => {
  const year = String(req.params.year)
  if (!/^\d{4}$/.test(year)) return res.status(400).json({ error: 'year must be like 2027' })
  const body = z.object({ items: z.array(Item).max(200) }).safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: body.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') })
  const items = body.data.items as HolidayItem[]
  const wrong = items.find((i) => !i.date.startsWith(`${year}-`))
  if (wrong) return res.status(400).json({ error: `${wrong.name}: the date ${wrong.date} is not in ${year}` })
  const file = await readHolidays()
  const before = file.years[year] ?? []
  file.years[year] = items
  await writeData('holidays.json', file)
  const national = items.filter((i) => i.kind === 'national').length
  const cuti = items.filter((i) => i.kind === 'cuti')
  await audit(me(res), 'calendar.holidays.save', year, 'ok', `${national} national holidays, ${cuti.length} cuti bersama (${cuti.filter((c) => c.follow).length} followed); before: ${before.length} items`)
  res.json({ ok: true })
})

calendar.put('/admin/teams/:name', requireRole(...ADMINS), async (req, res) => {
  const name = String(req.params.name).toLowerCase()
  const body = z.object({ enabled: z.boolean() }).safeParse(req.body)
  if (!body.success || !/^[a-z0-9._-]{1,64}$/.test(name)) return res.status(400).json({ error: 'Invalid request' })
  const off = new Set(await readTeamsOff())
  if (body.data.enabled) off.delete(name)
  else off.add(name)
  await writeData('team-calendars.json', { off: [...off].sort() })
  await audit(me(res), 'calendar.team.switch', `${name}@${cfg.mailDomain}`, 'ok', body.data.enabled ? 'Team calendar on' : 'Team calendar off')
  res.json({ ok: true })
})
