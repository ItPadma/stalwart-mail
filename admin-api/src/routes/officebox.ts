import { createHash, timingSafeEqual } from 'node:crypto'
import { Router, type Request } from 'express'
import { z } from 'zod'
import { audit } from '../audit.js'
import type { Admin } from '../auth.js'
import { cfg } from '../config.js'
import { readJson, readOfficeSets, readSettings, readStatus, writeJson } from './backups.js'

// The office box (the office PC): it stores backups "add-only", so the mail server can add backups there but never
// delete them. Its own cleanup (office-box/cleanup.py, a timer on the office PC) applies the limits set on the
// Backups page. It talks to these two endpoints with its own token (no Keycloak login: it's a machine).
// Several office boxes: each has its own login set in .env (OFFICEBOX_<n>_USER / _PASSWORD / _TOKEN); the token
// tells which box is calling, and a box sees and reports only the locations that use its set.
// admin-api never holds those tokens: it compares a fingerprint (sha256) with the runner's officebox-sets.json.
// The first version's single OFFICEBOX_TOKEN (passed to admin-api) still works as set 1.
//   GET  /admin-api/officebox/policy  -> the office-box locations: repo name, limits, cleanup time
//   POST /admin-api/officebox/report  -> the result of one cleanup (kept / removed / error)
export const officebox = Router()
const SYSTEM: Admin = { id: 'system', email: 'office box', name: 'office box', roles: [] }

// Which login set this token belongs to, or null
async function setOf(req: Request): Promise<number | null> {
  const got = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
  if (!got) return null
  const hash = Buffer.from(createHash('sha256').update(got).digest('hex'))
  for (const [n, s] of Object.entries(await readOfficeSets())) {
    if (s.tokenSha256 && s.tokenSha256.length === hash.length && timingSafeEqual(hash, Buffer.from(s.tokenSha256))) return Number(n)
  }
  const legacy = cfg.officeboxToken
  if (legacy && got.length === legacy.length && timingSafeEqual(Buffer.from(got), Buffer.from(legacy))) return 1
  return null
}

const repoOf = (url: string) => new URL(url).pathname.replace(/^\/+/, '')

officebox.use(async (req, res, next) => {
  if (!cfg.officeboxToken && !Object.values(await readOfficeSets()).some((s) => s.tokenSha256))
    return res.status(503).json({ error: 'No office box token is set on the mail server (OFFICEBOX_<n>_TOKEN in .env)' })
  const set = await setOf(req)
  if (!set) return res.status(401).json({ error: 'Wrong office box token' })
  res.locals.loginSet = set
  next()
})
const mine = (l: { type?: string; loginSet?: number }, set: number) => l.type === 'office' && (l.loginSet ?? 1) === set

officebox.get('/policy', async (_req, res) => {
  const s = await readSettings()
  const locations = (s?.locations ?? [])
    .filter((l) => mine(l, res.locals.loginSet) && l.enabled)
    .map((l) => ({ id: l.id, name: l.name, repo: repoOf(l.path), keep: l.keep, cleanupAt: l.cleanupAt, nightlyOnly: !!l.use.nightly }))
  res.json({ at: new Date().toISOString(), timeZone: cfg.timeZone, schedule: s?.schedule ?? null, locations })
})

export type OfficeReport = { ok: boolean; at: string; error?: string; kept?: number; removed?: number; repoSize?: number; snapshotCount?: number }
const Report = z.object({
  locationId: z.string().max(40),
  ok: z.boolean(),
  error: z.string().max(500).optional(),
  kept: z.record(z.string(), z.array(z.string())).optional(), // snapshot id (8) -> roles
  removed: z.number().int().min(0).optional(),
  repoSize: z.number().min(0).optional(),
  snapshotCount: z.number().int().min(0).optional(),
})

officebox.post('/report', async (req, res) => {
  const body = Report.safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: 'Invalid report' })
  const r = body.data
  const s = await readSettings()
  const loc = s?.locations.find((l) => l.id === r.locationId && mine(l, res.locals.loginSet))
  if (!loc) return res.status(404).json({ error: 'Unknown office box location' })
  const at = new Date().toISOString()
  const reports = await readJson<Record<string, OfficeReport>>('officebox-report.json', {})
  reports[r.locationId] = { ok: r.ok, at, error: r.error, kept: r.kept ? Object.keys(r.kept).length : undefined, removed: r.removed, repoSize: r.repoSize, snapshotCount: r.snapshotCount }
  await writeJson('officebox-report.json', reports)
  if (r.ok && r.kept) {
    // History labels ("Kept as Daily" / "Removed") for this location, like the runner writes for folders
    const kept = await readJson<Record<string, unknown>>('kept.json', {})
    kept[r.locationId] = { at: at.slice(0, 19), snapshots: r.kept }
    await writeJson('kept.json', kept)
  }
  await audit(SYSTEM, 'backup.officebox.cleanup', loc.name, r.ok ? 'ok' : 'failed', r.ok ? `kept ${Object.keys(r.kept ?? {}).length}, removed ${r.removed ?? 0}` : (r.error ?? 'failed'))
  res.json({ ok: true })
})

// ---------------------------------------------------------------- for Monitoring ("Office box" alert)
const clockFmt = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: cfg.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
// The last time a cleanup at "HH:MM" (office time) should have finished: its time + 1 hour, today or yesterday
function lastDue(at: string, now = new Date()) {
  const p = Object.fromEntries(clockFmt().formatToParts(now).map((x) => [x.type, x.value]))
  const offsetMs = Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`) - Math.floor(now.getTime() / 60_000) * 60_000 // office time - UTC
  let t = Date.parse(`${p.year}-${p.month}-${p.day}T${at}:00Z`) - offsetMs + 3600_000
  while (t > now.getTime()) t -= 86400_000
  return t
}

// Problem text, or null when all is fine. Unreachable (folder check by the runner, every 5 min), cleanup failed,
// or no report 1 hour after the cleanup time (only once that location has received a backup before then).
export async function officeboxProblem(): Promise<string | null> {
  const s = await readSettings()
  const office = (s?.locations ?? []).filter((l) => l.type === 'office' && l.enabled)
  if (!office.length) return null
  const [checks, reports, status] = await Promise.all([
    readJson<{ checkedAt?: string; locations?: Record<string, { ok: boolean; error?: string }> }>('location-check.json', {}),
    readJson<Record<string, OfficeReport>>('officebox-report.json', {}),
    readStatus(),
  ])
  const out: string[] = []
  for (const l of office) {
    const c = checks.locations?.[l.id]
    if (c && !c.ok) out.push(`${l.name}: not reachable (${c.error ?? 'no answer'}). VPN down or office PC off?`)
    const rep = reports[l.id]
    if (rep && !rep.ok) out.push(`${l.name}: its cleanup failed: ${rep.error ?? 'unknown reason'}`)
    const due = lastDue(l.cleanupAt ?? '23:30')
    const hadBackup = status.history.some((h) => h.ok && Date.parse(h.startedAt) < due - 3600_000 && h.results?.some((x) => x.locationId === l.id && x.ok))
    if (hadBackup && (!rep || Date.parse(rep.at) < due - 3600_000))
      out.push(`${l.name}: no cleanup report since ${l.cleanupAt} (the office box cleans up itself; check its timer)`)
  }
  return out.length ? out.join('\n') : null
}
