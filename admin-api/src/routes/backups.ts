import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Router } from 'express'
import { z } from 'zod'
import { audit } from '../audit.js'
import { requireRole, type Admin } from '../auth.js'
import { cfg, ROLES } from '../config.js'

// Admin › Backups. The backups themselves run on the server (infra/backup/runner.py, systemd timer);
// this page reads their status and writes their settings (infra/backup is mounted at /backup).
//   admin:       status, "Back up now", history with OK / Failed
//   super admin: + full backup, schedule, locations, notifications, folder paths, logs, snapshot ids
export const backups = Router()
const VIEW = [ROLES.superAdmin, ROLES.admin]

export type LocationResult = {
  locationId: string
  name: string
  path: string
  ok: boolean
  error?: string
  snapshot?: string
  bytesAdded?: number
  repoSize?: number
  snapshotCount?: number
  keptAs?: string[] // Saved backups limit: latest | manual | daily | weekly | monthly | yearly | archive
  removed?: boolean // deleted by the Saved backups limit
  archive?: { snapshot: string; bytesAdded: number; folders: string[] } // the archive folders, with the Daily backup
  archiveWarning?: string // archive (partly) not included: the mail backup still counts
  setProblem?: 'missing' | 'different' // the location's backup set is gone or replaced (runner.py: backup set lock)
}
export type BackupRun = {
  id: string
  reason: 'scheduled' | 'nightly' | 'weekly' | 'monthly' | 'yearly' | 'manual' | 'archive'
  covers?: string[] // plans set for the same time that this one backup counts for
  kind: 'quick' | 'full'
  requestedBy: string
  intervalHours?: number
  startedAt: string
  endedAt?: string
  ok: boolean
  error?: string
  results?: LocationResult[]
  log?: string[]
}
export type BackupStatus = { running?: BackupRun | null; history: BackupRun[] }

const Keep = z.object({
  interval: z.number().int().min(0).max(200),
  daily: z.number().int().min(0).max(365),
  weekly: z.number().int().min(0).max(260),
  monthly: z.number().int().min(0).max(240),
  yearly: z.number().int().min(0).max(50),
  archive: z.number().int().min(0).max(365).default(7), // archive backups (newest N), when "Back up the archive here" is on
  // "Back up now" / full backups (newest N), their own row; 9999 = no limit (keep them all)
  manual: z.union([z.number().int().min(0).max(100), z.literal(9999)]).default(3),
})
export const OFFICE_URL = /^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?\/[A-Za-z0-9._-]+$/
const Location = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  isDefault: z.boolean().optional(), // the "Default backup": always on, always every-N-hours + nightly
  name: z.string().trim().min(1).max(40),
  // folder: a restic folder on this server. office: the office PC's restic REST server (add-only), path = its address
  type: z.enum(['folder', 'office']).default('folder'),
  path: z.string().trim().max(200),
  cleanupAt: z.string().regex(/^(19|2[0-3]|0[0-4]):[0-5]\d$/, 'Cleanup times must be between 19:00 and 04:30').default('23:30'), // office box: when it cleans up itself
  loginSet: z.number().int().min(1).max(99).default(1), // office box: OFFICEBOX_<n>_USER / _PASSWORD / _TOKEN in .env (one set per box)
  enabled: z.boolean(),
  use: z.object({ quick: z.boolean(), nightly: z.boolean(), weekly: z.boolean(), monthly: z.boolean(), yearly: z.boolean(), manual: z.boolean(), archive: z.boolean().default(false) }),
  keep: Keep,
}).superRefine((l, ctx) => {
  const k = l.keep
  if (l.type === 'office' ? !OFFICE_URL.test(l.path) : !/^\/[A-Za-z0-9._\-/]+$/.test(l.path) || l.path.split('/').includes('..') || /^\/+$/.test(l.path))
    ctx.addIssue({
      code: 'custom',
      path: ['path'],
      message: l.type === 'office' ? 'Office box address: like http://10.8.0.2:8000/mail (no login in it: that is in .env)' : 'Folder must be a full path on the server without spaces, e.g. /mnt/backup-disk/restic-repo',
    })
  // Default backup: always Periodic + Daily, at least 1 each (the 1-week minimum). Weekly / Monthly / Yearly are optional.
  // Other locations: any row can be 0, but not all of them.
  if (l.isDefault && !(l.use.quick && l.use.nightly && k.interval >= 1 && k.daily >= 1))
    ctx.addIssue({ code: 'custom', path: ['keep'], message: 'Default backup: it always receives Periodic and Daily backups, and keeps at least 1 of each' })
  if (l.use.manual && k.manual < 1) ctx.addIssue({ code: 'custom', path: ['keep'], message: 'Manual backups: keep at least 1' })
  if (l.use.archive && k.archive < 1)
    ctx.addIssue({ code: 'custom', path: ['keep'], message: 'Archive backups: keep at least 1' })
  if (!l.isDefault && k.interval + k.daily + k.weekly + k.monthly + k.yearly + (l.use.manual ? k.manual : 0) + (l.use.archive ? k.archive : 0) < 1)
    ctx.addIssue({ code: 'custom', path: ['keep'], message: 'Saved backups limit: keep at least 1 backup in one of the rows' })
})
const Notify = z.object({ report: z.boolean(), alert: z.boolean() })
export const Settings = z
  .object({
    schedule: z.object({
      intervalHours: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(6), z.literal(8), z.literal(12), z.literal(24)]),
      // Night only: 19:00 to 04:59 (keeps the nightly pause out of office hours)
      nightlyAt: z.string().regex(/^(19|2[0-3]|0[0-4]):[0-5]\d$/, 'The daily backup must be between 19:00 and 04:30'),
      nightlyPause: z.boolean(),
      // Weekly / monthly / yearly: their own run on their day, at their own (night) time, with their own pause switch
      weeklyDay: z.number().int().min(1).max(7).default(7), // 1 = Monday ... 7 = Sunday
      weeklyAt: z.string().regex(/^(19|2[0-3]|0[0-4]):[0-5]\d$/, 'Backup times must be between 19:00 and 04:30').default('03:00'),
      weeklyPause: z.boolean().default(true),
      monthlyDay: z.enum(['first', 'last']).default('last'),
      monthlyAt: z.string().regex(/^(19|2[0-3]|0[0-4]):[0-5]\d$/, 'Backup times must be between 19:00 and 04:30').default('03:30'),
      monthlyPause: z.boolean().default(true),
      yearlyDay: z.enum(['jan1', 'dec31']).default('dec31'),
      yearlyAt: z.string().regex(/^(19|2[0-3]|0[0-4]):[0-5]\d$/, 'Backup times must be between 19:00 and 04:30').default('04:00'),
      yearlyPause: z.boolean().default(true),
      // The archive backup: once a day at its own night time, never stops mail
      archiveAt: z.string().regex(/^(19|2[0-3]|0[0-4]):[0-5]\d$/, 'Backup times must be between 19:00 and 04:30').default('03:00'),
    }),
    locations: z.array(Location).min(1).max(5),
    notify: Notify,
    composeProject: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/).default('infra'),
  })
  .superRefine((s, ctx) => {
    const ids = new Set(s.locations.map((l) => l.id))
    if (ids.size !== s.locations.length) ctx.addIssue({ code: 'custom', message: 'Two locations have the same id' })
    const paths = new Set(s.locations.map((l) => l.path))
    if (paths.size !== s.locations.length) ctx.addIssue({ code: 'custom', message: 'Two locations use the same folder' })
    const defaults = s.locations.filter((l) => l.isDefault)
    if (defaults.length !== 1) ctx.addIssue({ code: 'custom', message: 'There must be exactly one Default backup location' })
    else if (!defaults[0].enabled || !(['quick', 'nightly'] as const).every((t) => defaults[0].use[t]))
      ctx.addIssue({ code: 'custom', message: 'The Default backup is always on and always receives periodic and daily backups' })
    else if (defaults[0].type === 'office') ctx.addIssue({ code: 'custom', message: 'The Default backup must be a folder on this server' })
    if (!s.locations.some((l) => l.enabled && l.use.manual)) ctx.addIssue({ code: 'custom', message: 'At least one switched-on location must receive manual backups' })
  })
export type BackupSettings = z.infer<typeof Settings>

const file = (name: string) => join(cfg.backupDir, name)
export async function readJson<T>(name: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file(name), 'utf8')) as T
  } catch {
    return fallback
  }
}
export async function writeJson(name: string, data: unknown) {
  const tmp = file(`${name}.tmp`)
  await writeFile(tmp, JSON.stringify(data, null, 2))
  await rename(tmp, file(name))
}

export const readStatus = () => readJson<BackupStatus>('status.json', { history: [] })
// Settings in the current shape (the first version had one location; the server converts it too)
export async function readSettings(): Promise<BackupSettings | null> {
  const raw = await readJson<any>('settings.json', null)
  if (!raw) return null
  if (raw.location) {
    const k = raw.keep ?? {}
    return {
      schedule: {
        intervalHours: raw.intervalHours ?? 4, nightlyAt: raw.nightlyAt ?? '02:00', nightlyPause: raw.nightlyPause ?? true,
        weeklyDay: 7, weeklyAt: '03:00', weeklyPause: true, monthlyDay: 'last', monthlyAt: '03:30', monthlyPause: true, yearlyDay: 'dec31', yearlyAt: '04:00', yearlyPause: true,
        archiveAt: '03:00',
      },
      locations: [
        {
          id: 'local',
          name: 'Default backup',
          isDefault: true,
          type: 'folder' as const,
          cleanupAt: '23:30',
          loginSet: 1,
          path: raw.location,
          enabled: true,
          use: { quick: true, nightly: true, weekly: true, monthly: true, yearly: true, manual: true, archive: false },
          keep: { interval: k.last ?? 6, daily: k.daily ?? 7, weekly: k.weekly ?? 4, monthly: k.monthly ?? 12, yearly: k.yearly ?? 0, archive: 7, manual: 3 },
        },
      ],
      notify: { report: raw.notify?.success ?? true, alert: raw.notify?.failure ?? true },
      composeProject: raw.composeProject ?? 'infra',
    }
  }
  const s = raw as BackupSettings
  const defaults = {
    weeklyDay: 7, weeklyAt: '03:00', weeklyPause: true,
    monthlyDay: 'last', monthlyAt: '03:30', monthlyPause: true,
    yearlyDay: 'dec31', yearlyAt: '04:00', yearlyPause: true,
    archiveAt: '03:00',
  } as const
  s.schedule = { ...defaults, ...s.schedule } // saved before these options existed
  for (const l of s.locations ?? []) {
    // locations saved before the weekly / monthly / yearly runs existed receive them like the daily backup
    const use = l.use as Partial<typeof l.use>
    l.use = { ...l.use, weekly: use.weekly ?? !!use.nightly, monthly: use.monthly ?? !!use.nightly, yearly: use.yearly ?? !!use.nightly, archive: use.archive ?? false }
    l.keep = { ...l.keep, archive: l.keep.archive ?? 7, manual: l.keep.manual ?? 3 }
    l.type ??= 'folder'
    l.cleanupAt ??= '23:30'
    l.loginSet ??= 1
  }
  if (s.locations?.length && !s.locations.some((l) => l.isDefault)) {
    s.locations[0] = { ...s.locations[0], isDefault: true, name: s.locations[0].name === 'Local disk' ? 'Default backup' : s.locations[0].name }
  }
  return s
}

// Office box logins in .env: OFFICEBOX_<n>_USER / _PASSWORD / _TOKEN, one set per box. The runner (on the server, where
// .env lives) writes this list: names, yes/no, and a one-way fingerprint of each token, never a secret.
export type OfficeSet = { user: string; password: boolean; token: boolean; tokenSha256: string }
export const readOfficeSets = async () => (await readJson<{ sets?: Record<string, OfficeSet> }>('officebox-sets.json', {})).sets ?? {}

// ---------- Audit: every change by name, with a plain sentence ----------
const USE_LABEL = { quick: 'Periodic', nightly: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly', manual: 'Manual', archive: 'Archive' } as const
const WEEKDAY = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const MONTH_DAY = { first: 'first day of the month', last: 'last day of the month' } as const
const YEAR_DAY = { jan1: '1 January', dec31: '31 December' } as const
const uses = (l: BackupSettings['locations'][number]) => (Object.keys(USE_LABEL) as (keyof typeof USE_LABEL)[]).filter((k) => l.use[k]).map((k) => USE_LABEL[k]).join(', ')
const keeps = (k: BackupSettings['locations'][number]['keep']) =>
  `periodic ${k.interval}, manual ${k.manual === 9999 ? 'no limit' : (k.manual ?? 3)}, daily ${k.daily}, weekly ${k.weekly}, monthly ${k.monthly}, yearly ${k.yearly}, archive ${k.archive ?? 7}`

export function describeChanges(a: BackupSettings | null, b: BackupSettings): [action: string, target: string, detail: string][] {
  const out: [string, string, string][] = []
  const sa = a?.schedule
  const sb = b.schedule
  if (!sa || sa.intervalHours !== sb.intervalHours) out.push(['backup.schedule', 'schedule', `Periodic backup every ${sa?.intervalHours ?? '?'} → ${sb.intervalHours} hours`])
  if (!sa || sa.nightlyAt !== sb.nightlyAt) out.push(['backup.schedule', 'schedule', `Daily backup at ${sa?.nightlyAt ?? '?'} → ${sb.nightlyAt}`])
  if (!sa || sa.nightlyPause !== sb.nightlyPause) out.push(['backup.schedule', 'schedule', `Stop mail during the daily backup: ${sb.nightlyPause ? 'on' : 'off'}`])
  if (sa && (sa.archiveAt ?? '03:00') !== sb.archiveAt) out.push(['backup.schedule', 'schedule', `Archive backup at ${sa.archiveAt ?? '03:00'} → ${sb.archiveAt}`])
  const DAY = { weekly: (v: unknown) => WEEKDAY[Number(v ?? 7)], monthly: (v: unknown) => MONTH_DAY[(v ?? 'last') as 'first' | 'last'], yearly: (v: unknown) => YEAR_DAY[(v ?? 'dec31') as 'jan1' | 'dec31'] }
  for (const t of ['weekly', 'monthly', 'yearly'] as const) {
    const name = `${t[0].toUpperCase()}${t.slice(1)} backup`
    if (!sa) continue
    if (sa[`${t}Day`] !== sb[`${t}Day`]) out.push(['backup.schedule', 'schedule', `${name}: ${DAY[t](sa[`${t}Day`])} → ${DAY[t](sb[`${t}Day`])}`])
    if (sa[`${t}At`] !== sb[`${t}At`]) out.push(['backup.schedule', 'schedule', `${name} at ${sa[`${t}At`] ?? '?'} → ${sb[`${t}At`]}`])
    if (sa[`${t}Pause`] !== sb[`${t}Pause`]) out.push(['backup.schedule', 'schedule', `Stop mail during the ${t} backup: ${sb[`${t}Pause`] ? 'on' : 'off'}`])
  }
  const before = new Map((a?.locations ?? []).map((l) => [l.id, l]))
  for (const l of b.locations) {
    const o = before.get(l.id)
    if (!o) {
      out.push(['backup.location.add', l.name, `Added ${l.name} (${l.path}), receives ${uses(l)}, keeps ${keeps(l.keep)}`])
      continue
    }
    if (o.enabled !== l.enabled) out.push([l.enabled ? 'backup.location.on' : 'backup.location.off', l.name, `Switched ${l.enabled ? 'on' : 'off'} ${l.name}`])
    const edits: string[] = []
    if (o.name !== l.name) edits.push(`name ${o.name} → ${l.name}`)
    if (o.path !== l.path) edits.push(`${l.type === 'office' ? 'address' : 'folder'} ${o.path} → ${l.path}`)
    if (l.type === 'office' && (o.cleanupAt ?? '23:30') !== l.cleanupAt) edits.push(`cleanup on the office box at ${o.cleanupAt ?? '23:30'} → ${l.cleanupAt}`)
    if (l.type === 'office' && (o.loginSet ?? 1) !== l.loginSet) edits.push(`login set ${o.loginSet ?? 1} → ${l.loginSet}`)
    if (uses(o) !== uses(l)) edits.push(`receives ${uses(o) || 'nothing'} → ${uses(l)}`)
    if (keeps(o.keep) !== keeps(l.keep)) edits.push(`keeps ${keeps(o.keep)} → ${keeps(l.keep)}`)
    if (edits.length) out.push(['backup.location.edit', l.name, `Changed ${o.name}: ${edits.join('; ')}`])
  }
  for (const o of a?.locations ?? []) {
    if (!b.locations.some((l) => l.id === o.id)) out.push(['backup.location.delete', o.name, `Deleted ${o.name} (${o.path}); backups already there are kept`])
  }
  return out
}

// What an admin (not super admin) may see of a run
const forAdmin = (r: BackupRun): BackupRun => ({
  id: r.id,
  reason: r.reason,
  covers: r.covers,
  kind: r.kind,
  requestedBy: r.requestedBy,
  intervalHours: r.intervalHours,
  startedAt: r.startedAt,
  endedAt: r.endedAt,
  ok: r.ok,
  results: r.results?.map((x) => ({ locationId: x.locationId, name: x.name, path: '', ok: x.ok, keptAs: x.keptAs, removed: x.removed, archiveWarning: x.archiveWarning, setProblem: x.setProblem })),
})

// Label each backup with what the Saved backups limit keeps it as (from kept.json, written at each cleanup)
type Kept = Record<string, { at: string; snapshots: Record<string, string[]> }>
function labelRuns(status: BackupStatus, kept: Kept | null): BackupStatus {
  if (!kept) return status
  const label = (r: BackupRun): BackupRun => ({
    ...r,
    results: r.results?.map((x) => {
      const k = kept[x.locationId]
      if (!x.ok || !x.snapshot || !k) return x
      const roles = k.snapshots[x.snapshot.slice(0, 8)]
      if (roles) return { ...x, keptAs: roles }
      return r.startedAt < k.at ? { ...x, removed: true } : x // made after the last cleanup: not decided yet
    }),
  })
  return { ...status, history: status.history.map(label) }
}

backups.get('/', requireRole(...VIEW), async (_req, res) => {
  const admin = res.locals.admin as Admin
  const isSuper = admin.roles.includes(ROLES.superAdmin)
  const [settings, rawStatus, pending, checks, kept, office, sets] = await Promise.all([
    readSettings(),
    readStatus(),
    readJson<unknown>('run-now.json', null),
    readJson<unknown>('location-check.json', null), // written by the runner: can each folder be used?
    readJson<Kept | null>('kept.json', null), // which backups the Saved backups limit keeps, and as what
    readJson<unknown>('officebox-report.json', null), // the office box's own cleanup reports
    readOfficeSets(), // which office box logins exist in .env (written by the runner)
  ])
  const status = labelRuns(rawStatus, kept)
  res.json({
    settings: isSuper ? settings : settings ? { schedule: settings.schedule } : null,
    status: isSuper ? status : { running: status.running ? forAdmin(status.running) : null, history: status.history.map(forAdmin) },
    runRequested: !!pending,
    checks: isSuper ? checks : null,
    officeReports: isSuper ? office : null,
    // for the "Login" dropdown: names and yes/no only (the token fingerprints stay on the server)
    officeboxSets: isSuper ? Object.fromEntries(Object.entries(sets).map(([n, x]) => [n, { user: x.user, password: x.password, token: x.token }])) : null,
  })
})

// Schedule and locations: super admin only, and only after "I understand the consequences"
backups.put('/settings', requireRole(ROLES.superAdmin), async (req, res) => {
  const admin = res.locals.admin as Admin
  if (req.body?.understood !== true) return res.status(400).json({ error: 'Please confirm that you understand the consequences.' })
  const before = await readSettings()
  const parsed = Settings.safeParse({ ...req.body?.settings, notify: before?.notify ?? { report: true, alert: true }, composeProject: before?.composeProject ?? 'infra' })
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues.map((i) => i.message).join('; ') })
  const oldDefault = before?.locations.find((l) => l.isDefault)
  if (oldDefault && !parsed.data.locations.some((l) => l.id === oldDefault.id && l.isDefault))
    return res.status(400).json({ error: 'The Default backup cannot be deleted or replaced' })
  const savedAt = new Date().toISOString() // the page waits for a folder check newer than this
  await writeJson('settings.json', parsed.data)
  for (const [action, target, detail] of describeChanges(before, parsed.data)) await audit(admin, action, target, 'ok', detail)
  res.json({ ok: true, savedAt })
})

// Notification switches: harmless, no checkbox needed
backups.put('/notify', requireRole(ROLES.superAdmin), async (req, res) => {
  const admin = res.locals.admin as Admin
  const parsed = Notify.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid notification settings' })
  const current = await readSettings()
  if (!current) return res.status(409).json({ error: 'The backup timer has not run yet on the server. Install it first.' })
  await writeJson('settings.json', { ...current, notify: parsed.data })
  if (current.notify.report !== parsed.data.report) await audit(admin, 'backup.notify', 'Daily report', 'ok', `Daily report: ${parsed.data.report ? 'on' : 'off'}`)
  if (current.notify.alert !== parsed.data.alert) await audit(admin, 'backup.notify', 'Failure alert', 'ok', `Alert when a backup fails: ${parsed.data.alert ? 'on' : 'off'}`)
  res.json({ ok: true })
})

// "Back up now" (admin) or "Full backup" (super admin, pauses mail)
backups.post('/run', requireRole(...VIEW), async (req, res) => {
  const admin = res.locals.admin as Admin
  const kind = req.body?.kind === 'full' ? 'full' : 'quick'
  if (kind === 'full' && !admin.roles.includes(ROLES.superAdmin)) return res.status(403).json({ error: 'Only a super admin can start a full backup.' })
  if (kind === 'full' && req.body?.understood !== true) return res.status(400).json({ error: 'Please confirm that you understand mail stops during the backup.' })
  await writeJson('run-now.json', { kind, requestedBy: admin.email, at: new Date().toISOString() })
  await audit(admin, 'backup.run', kind === 'full' ? 'Full backup' : 'Back up now', 'ok', kind === 'full' ? 'Started a full backup (mail paused)' : 'Started a backup')
  res.json({ ok: true })
})
