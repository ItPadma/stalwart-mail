import { randomBytes } from 'node:crypto'
import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { audit } from '../audit.js'
import { requireRole, type Admin } from '../auth.js'
import { cfg, ROLES } from '../config.js'
import { attachmentNames, textPreview } from '../mime.js'
import { readSettings as readBackupSettings } from './backups.js'
import { restoreEmail } from '../stalwart.js'
import { ZipWriter } from '../zip.js'
import { q, where, type ArchiveRow, type Filter } from '../archive/db.js'
import { addLocation, AGES, answerCopy, cancelCopy, editLocation, isRunning, isStopping, locOf, readSettings, readState, removeLocation, requestStop, RETENTIONS, saveSettings, startCopy, startRun, TIMES, type ArchiveSettings } from '../archive/engine.js'
import { checkLocation, readEmail, relPath } from '../archive/store.js'

// Admin › Archive
//   admin + super admin: status, search, open, download (.eml / .zip), restore
//   super admin only:    settings (location, time, age, keep rule), Run now / Stop, copy between locations
export const archive = Router()
const VIEW = [ROLES.superAdmin, ROLES.admin]
const SUPER = [ROLES.superAdmin]
const me = (res: Response) => res.locals.admin as Admin

const toDto = (r: ArchiveRow) => ({
  id: Number(r.id),
  mailbox: r.account_name,
  folder: r.folder,
  from: r.from_addr,
  to: r.to_addr,
  subject: r.subject || '(no subject)',
  receivedAt: r.received_at,
  archivedAt: r.archived_at,
  size: Number(r.size_bytes),
  hasAttachment: r.has_attachment,
  restoredAt: r.restored_at,
  restoredBy: r.restored_by,
})

async function rowById(id: number) {
  const { rows } = await q<ArchiveRow>('SELECT * FROM archive_email WHERE id = $1', [id])
  return rows[0] ?? null
}
const fileOf = async (r: ArchiveRow) => {
  const s = await readSettings()
  return readEmail(s.locations, s.location, relPath(r.account_id, r.received_at, r.sha256), r.sha256)
}

// ---------------------------------------------------------------- overview
archive.get('/', requireRole(...VIEW), async (_req, res) => {
  const settings = await readSettings()
  const [state, locations, backup] = await Promise.all([readState(), Promise.all(settings.locations.map(checkLocation)), readBackupSettings()])
  const { locations: _list, ...plain } = settings
  let totals = { count: 0, bytes: 0, oldest: null as string | null, newest: null as string | null }
  let mailboxes: string[] = []
  let dbError: string | null = null
  try {
    const t = await q('SELECT count(*)::bigint AS n, coalesce(sum(size_bytes),0)::bigint AS b, min(received_at) AS o, max(received_at) AS w FROM archive_email')
    totals = { count: Number(t.rows[0].n), bytes: Number(t.rows[0].b), oldest: t.rows[0].o, newest: t.rows[0].w }
    mailboxes = (await q<{ account_name: string }>('SELECT DISTINCT account_name FROM archive_email ORDER BY 1')).rows.map((r) => r.account_name)
  } catch (e) {
    dbError = `The archive index (Postgres) is not reachable: ${e instanceof Error ? e.message : String(e)}`
  }
  res.json({
    settings: plain,
    allowedPaths: cfg.archiveAllowedPaths,
    choices: { times: TIMES, ages: AGES, retentions: RETENTIONS },
    locations,
    running: isRunning(),
    stopping: isStopping(),
    current: state.current,
    history: state.history.slice(0, 10),
    copy: state.copy,
    copyHistory: state.copyHistory,
    totals,
    mailboxes,
    dbError,
    testDays: cfg.archiveAfterDays,
    backupSchedule: backup?.schedule ?? null,
  })
})

// ---------------------------------------------------------------- settings (super admin)
const SettingsBody = z
  .object({
    active: z.boolean(),
    location: z.string().min(1).max(60),
    runAt: z.string().refine((t) => TIMES.includes(t), 'Choose a night time between 19:00 and 04:30'),
    ageYears: z.number().refine((n) => (AGES as readonly number[]).includes(n), 'Choose 1, 2, 3 or 5 years'),
    retentionYears: z.number().refine((n) => (RETENTIONS as readonly number[]).includes(n), 'Choose Never, 5, 7 or 10 years'),
  })
  .refine((s) => !s.retentionYears || s.retentionYears > s.ageYears, 'The keep rule must be longer than the archive age')

const RETENTION_TEXT = (n: number) => (n ? `older than ${n} years` : 'never')
function describe(a: ArchiveSettings, b: ArchiveSettings) {
  const out: string[] = []
  const name = (id: string) => locOf(a, id)?.name ?? id
  if (a.active !== b.active) out.push(b.active ? 'automatic archive activated' : 'automatic archive deactivated')
  if (a.location !== b.location) out.push(`location ${name(a.location)} → ${name(b.location)}`)
  if (a.runAt !== b.runAt) out.push(`runs at ${a.runAt} → ${b.runAt}`)
  if (a.ageYears !== b.ageYears) out.push(`archive mail older than ${a.ageYears} → ${b.ageYears} years`)
  if (a.retentionYears !== b.retentionYears) out.push(`delete archived mail ${RETENTION_TEXT(a.retentionYears)} → ${RETENTION_TEXT(b.retentionYears)}`)
  return out
}

archive.put('/settings', requireRole(...SUPER), async (req, res) => {
  const body = SettingsBody.safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: body.error.issues.map((i) => i.message).join('; ') })
  const before = await readSettings()
  if (body.data.location !== before.location) {
    const target = locOf(before, body.data.location)
    if (!target) return res.status(400).json({ error: 'Unknown location.' })
    const loc = await checkLocation(target)
    if (loc.status !== 'ok') return res.status(400).json({ error: `"${target.name}" can't be used: ${loc.detail}` })
  }
  const next = { ...before, ...body.data }
  await saveSettings(next)
  const changes = describe(before, next)
  if (changes.length) await audit(me(res), 'archive.settings', 'archive', 'ok', changes.join('; '))
  res.json({ ok: true })
})

archive.post('/run', requireRole(...SUPER), async (_req, res) => {
  const run = await startRun(me(res))
  await audit(me(res), 'archive.runNow', 'archive', 'ok', 'Started an archive run by hand')
  res.json(run)
})
archive.post('/stop', requireRole(...SUPER), async (_req, res) => {
  await requestStop()
  await audit(me(res), 'archive.stop', 'archive', 'ok', 'Asked the archive run to stop')
  res.json({ ok: true })
})

// ---------------------------------------------------------------- search
const SearchQuery = z.object({
  q: z.string().max(200).optional(),
  mailbox: z.string().max(120).optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(10).max(200).default(50),
})
const filterOf = (p: { q?: string; mailbox?: string; from?: string; to?: string; ids?: number[] }): Filter => ({ q: p.q, account: p.mailbox || undefined, from: p.from, to: p.to, ids: p.ids })

archive.get('/search', requireRole(...VIEW), async (req, res) => {
  const p = SearchQuery.safeParse(req.query)
  if (!p.success) return res.status(400).json({ error: p.error.issues.map((i) => i.message).join('; ') })
  const w = where(filterOf(p.data))
  const [rows, count] = await Promise.all([
    q<ArchiveRow>(`SELECT * FROM archive_email ${w.sql} ORDER BY received_at DESC, id DESC LIMIT ${p.data.limit} OFFSET ${(p.data.page - 1) * p.data.limit}`, w.values),
    q<{ n: string }>(`SELECT count(*)::bigint AS n FROM archive_email ${w.sql}`, w.values),
  ])
  res.json({ total: Number(count.rows[0].n), page: p.data.page, limit: p.data.limit, list: rows.rows.map(toDto) })
})

// ---------------------------------------------------------------- open / download / restore (logged)
archive.get('/emails/:id', requireRole(...VIEW), async (req, res) => {
  const r = await rowById(Number(req.params.id))
  if (!r) return res.status(404).json({ error: 'Not in the archive.' })
  const raw = (await fileOf(r)).toString('utf8')
  await audit(me(res), 'archive.open', r.account_name, 'ok', `"${r.subject}" (${r.received_at.toISOString().slice(0, 10)})`)
  res.json({ ...toDto(r), text: textPreview(raw), attachments: attachmentNames(raw) })
})

archive.get('/emails/:id/eml', requireRole(...VIEW), async (req, res) => {
  const r = await rowById(Number(req.params.id))
  if (!r) return res.status(404).json({ error: 'Not in the archive.' })
  const raw = await fileOf(r)
  await audit(me(res), 'archive.download', r.account_name, 'ok', `"${r.subject}" (.eml)`)
  res.setHeader('Content-Type', 'message/rfc822')
  res.setHeader('Content-Disposition', `attachment; filename="${clean(r.subject)}.eml"`)
  res.send(raw)
})

archive.post('/restore', requireRole(...VIEW), async (req, res) => {
  const body = z.object({ ids: z.array(z.number().int()).min(1).max(500) }).safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: 'Choose up to 500 emails.' })
  let restored = 0
  const errors: string[] = []
  for (const id of body.data.ids) {
    const r = await rowById(id)
    if (!r) continue
    try {
      const into = await restoreEmail(r.account_id, await fileOf(r), r.received_at.toISOString().replace(/\.\d{3}Z$/, 'Z'), r.folder)
      await q('UPDATE archive_email SET restored_at = now(), restored_by = $2 WHERE id = $1', [id, me(res).email])
      await audit(me(res), 'archive.restore', r.account_name, 'ok', `"${r.subject}" → ${into}`)
      restored++
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      errors.push(`"${r.subject}": ${msg}`)
      await audit(me(res), 'archive.restore', r.account_name, 'failed', `"${r.subject}": ${msg}`)
    }
  }
  res.json({ restored, failed: errors.length, errors: errors.slice(0, 5) })
})

// .zip of the ticked emails, or of every search result: one-time link (a browser download can't send the login token)
type Ticket = { filter: Filter; admin: Admin; label: string; expires: number }
const tickets = new Map<string, Ticket>()
archive.post('/export', requireRole(...VIEW), async (req, res) => {
  const body = z
    .object({ ids: z.array(z.number().int()).max(5000).optional(), q: z.string().max(200).optional(), mailbox: z.string().max(120).optional(), from: z.string().optional(), to: z.string().optional() })
    .safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: 'Invalid export request.' })
  for (const [k, v] of tickets) if (v.expires < Date.now()) tickets.delete(k)
  const filter = filterOf(body.data)
  const label = body.data.ids?.length ? `${body.data.ids.length} chosen emails` : `search: ${JSON.stringify({ q: body.data.q, mailbox: body.data.mailbox, from: body.data.from, to: body.data.to })}`
  const token = randomBytes(24).toString('base64url')
  tickets.set(token, { filter, admin: me(res), label, expires: Date.now() + 60_000 })
  res.json({ url: `/admin-api/archive-export/${token}` })
})

const clean = (s: string) =>
  s.replace(/[\u0000-\u001f<>:"/\\|?*]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 80) || 'no subject'
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: cfg.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const stamp = (d: Date) => {
  const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day} ${p.hour}${p.minute}`
}

// GET /admin-api/archive-export/:token (no login: the one-time link is the permission)
export async function downloadArchiveExport(req: Request, res: Response) {
  const token = String(req.params.token)
  const t = tickets.get(token)
  tickets.delete(token)
  if (!t || t.expires < Date.now()) return res.status(410).type('text').send('This download link has expired. Start the download again from Admin › Archive.')
  const w = where(t.filter)
  res.setHeader('Content-Type', 'application/zip')
  res.setHeader('Content-Disposition', `attachment; filename="archive-${new Date().toISOString().slice(0, 10)}.zip"`)
  res.setHeader('Cache-Control', 'no-store')
  let stopped = false
  res.on('close', () => (stopped = true))
  const zip = new ZipWriter(res)
  const used = new Set<string>()
  let count = 0
  await audit(t.admin, 'archive.export', 'archive', 'ok', `started: ${t.label}`)
  try {
    let lastId = 0
    for (;;) {
      const page = await q<ArchiveRow>(`SELECT * FROM archive_email ${w.sql ? `${w.sql} AND` : 'WHERE'} id > $${w.values.length + 1} ORDER BY id LIMIT 200`, [...w.values, lastId])
      if (!page.rows.length || stopped) break
      for (const r of page.rows) {
        if (stopped) break
        lastId = Number(r.id)
        const base = `${clean(r.account_name)}/${r.folder.split('/').map(clean).join('/')}/${stamp(r.received_at)} - ${clean(r.subject)}`
        let name = `${base}.eml`
        for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base} (${i}).eml`
        used.add(name.toLowerCase())
        const raw = await fileOf(r)
        await zip.add(name, (async function* () { yield raw })(), r.received_at)
        count++
      }
    }
    if (stopped) throw new Error('download cancelled')
    await zip.finish()
    res.end()
    await audit(t.admin, 'archive.export', 'archive', 'ok', `finished: ${count} emails (${t.label})`)
  } catch (e) {
    await audit(t.admin, 'archive.export', 'archive', 'failed', `after ${count} emails: ${String(e)}`)
    res.destroy()
  }
}

// ---------------------------------------------------------------- copy between locations (super admin)
archive.post('/copy', requireRole(...SUPER), async (req, res) => {
  const body = z.object({ from: z.string().min(1).max(60), to: z.string().min(1).max(60) }).safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: 'Choose the two locations.' })
  try {
    res.json(await startCopy(body.data.from, body.data.to, me(res)))
  } catch (e) {
    res.status(409).json({ error: e instanceof Error ? e.message : String(e) })
  }
})
archive.post('/copy/answer', requireRole(...SUPER), async (req, res) => {
  const body = z.object({ choice: z.enum(['replace', 'keep', 'skip', 'cancel']) }).safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: 'Choose Replace, Keep both or Skip.' })
  try {
    answerCopy(body.data.choice)
    res.json({ ok: true })
  } catch (e) {
    res.status(409).json({ error: e instanceof Error ? e.message : String(e) })
  }
})
archive.post('/copy/cancel', requireRole(...SUPER), async (_req, res) => {
  try {
    cancelCopy()
    await audit(me(res), 'archive.copy', 'archive', 'ok', 'Cancelled the copy')
    res.json({ ok: true })
  } catch (e) {
    res.status(409).json({ error: e instanceof Error ? e.message : String(e) })
  }
})

// ---------------------------------------------------------------- locations: name + folder path (super admin)
const LocationBody = z.object({ name: z.string().max(60), path: z.string().max(300) })
const fail400 = (res: Response, e: unknown) => res.status(400).json({ error: e instanceof Error ? e.message : String(e) })

archive.post('/locations', requireRole(...SUPER), async (req, res) => {
  const body = LocationBody.safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: 'Type a name and a folder path.' })
  try {
    const loc = await addLocation(body.data.name, body.data.path)
    await audit(me(res), 'archive.location.add', loc.name, 'ok', loc.path)
    res.json(loc)
  } catch (e) {
    fail400(res, e)
  }
})
archive.put('/locations/:id', requireRole(...SUPER), async (req, res) => {
  const body = LocationBody.safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: 'Type a name and a folder path.' })
  try {
    const { before, after } = await editLocation(String(req.params.id), body.data.name, body.data.path)
    const what = [before.name !== after.name && `name ${before.name} → ${after.name}`, before.path !== after.path && `folder ${before.path} → ${after.path}`].filter(Boolean)
    if (what.length) await audit(me(res), 'archive.location.edit', after.name, 'ok', what.join('; '))
    res.json(after)
  } catch (e) {
    fail400(res, e)
  }
})
archive.delete('/locations/:id', requireRole(...SUPER), async (req, res) => {
  try {
    const loc = await removeLocation(String(req.params.id))
    await audit(me(res), 'archive.location.remove', loc.name, 'ok', `${loc.path} (folder and files left in place)`)
    res.json({ ok: true })
  } catch (e) {
    fail400(res, e)
  }
})
