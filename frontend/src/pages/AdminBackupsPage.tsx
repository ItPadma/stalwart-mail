import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, DatabaseBackup, HardDrive, Loader2, Pencil, Play, Plus, Save, Trash2, XCircle } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useAuth } from 'react-oidc-context'
import { adminApi, type BackupKeep, type BackupLocation, type BackupRun, type BackupSettings, type LocationCheck, type OfficeReport, type OfficeSet } from '../api/admin'
import AppLayout from '../components/AppLayout'
import Dialog from '../components/Dialog'
import Switch from '../components/Switch'
import { useConfirm } from '../hooks/useConfirm'
import { useNotice } from '../hooks/useNotice'
import { useRoles } from '../hooks/useRoles'
import { overlapLines } from '../utils/schedule'

// Admin › Backups. The backups run on the server (systemd timer + infra/backup/runner.py); this page
// shows their status and edits their settings. Every settings change shows its consequences and needs
// "I understand the consequences". Admins see status and history only; super admins see everything.
type UseKey = keyof BackupLocation['use']
const INTERVALS = [1, 2, 3, 4, 6, 8, 12, 24]
// Night only, in night order: 19:00, 19:30 … 23:30, 00:00 … 04:30 (24-hour)
const TIMES = Array.from({ length: 20 }, (_, i) => {
  const hour = (19 + Math.floor(i / 2)) % 24
  return `${String(hour).padStart(2, '0')}:${i % 2 ? '30' : '00'}`
})
const USE: { key: UseKey; label: (h: number) => string }[] = [
  { key: 'quick', label: (h) => `Periodic backup (${h} hours)` },
  { key: 'nightly', label: () => 'Daily' },
  { key: 'weekly', label: () => 'Weekly' },
  { key: 'monthly', label: () => 'Monthly' },
  { key: 'yearly', label: () => 'Yearly' },
  { key: 'manual', label: () => 'Manual' },
]
// The default backup needs at least 1 Periodic and 1 Daily (the 1-week minimum); other rows and locations can use 0 (but not 0 everywhere)
const KEEP_MIN: BackupKeep = { interval: 1, daily: 1, weekly: 0, monthly: 0, yearly: 0, archive: 0, manual: 0 }
const keepMin = (isDefault: boolean | undefined, key: keyof BackupKeep) => (isDefault ? KEEP_MIN[key] : 0)
// Used when a row is switched on for the first time
const DEFAULT_KEEP: BackupKeep = { interval: 6, daily: 7, weekly: 4, monthly: 12, yearly: 1, archive: 7, manual: 3 }
// Manual backups with the limit unchecked: keep them all (saved as 9999, so every runner version keeps them all)
const NO_LIMIT = 9999
const showNum = (v: number) => (v === NO_LIMIT ? 'no limit' : String(v))
// Which "Receives these backups" choices make a Saved backups limit row appear
const ROW_FOR: Record<keyof BackupKeep, UseKey[]> = { interval: ['quick'], manual: ['manual'], daily: ['nightly'], weekly: ['weekly'], monthly: ['monthly'], yearly: ['yearly'], archive: ['archive'] }
const rowShown = (use: BackupLocation['use'], key: keyof BackupKeep) => ROW_FOR[key].some((t) => !!use[t])
// The default backup can't switch off Periodic and Daily (weekly / monthly / yearly it can)
// The archive row is shown only while "Back up the archive here" is on, and then always keeps at least 1
const rowLocked = (isDefault: boolean | undefined, key: keyof BackupKeep) => key === 'archive' || (!!isDefault && (key === 'interval' || key === 'daily'))
// "1 week" of periodic backups at this interval (every 4 h: 42)
const weekOf = (h: number) => Math.round((7 * 24) / h)
// What is really saved: rows that are hidden count as 0
const effectiveKeep = (f: { use: BackupLocation['use']; keep: BackupKeep }): BackupKeep =>
  Object.fromEntries((Object.keys(f.keep) as (keyof BackupKeep)[]).map((k) => [k, rowShown(f.use, k) ? f.keep[k] : 0])) as BackupKeep
const KEEP_ROWS: { key: keyof BackupKeep; label: (h: number) => string; unit: string }[] = [
  { key: 'interval', label: (h) => `Periodic backups (${h} hours)`, unit: 'latest' },
  { key: 'manual', label: () => 'Manual backups', unit: 'latest' },
  { key: 'daily', label: () => 'Daily backups', unit: 'days' },
  { key: 'weekly', label: () => 'Weekly backups', unit: 'weeks' },
  { key: 'monthly', label: () => 'Monthly backups', unit: 'months' },
  { key: 'yearly', label: () => 'Yearly backups', unit: 'years' },
  { key: 'archive', label: () => 'Archive backups', unit: 'days' },
]
// Office box login sets from .env (listed by the runner): complete = user, password and token all there
const setReady = (s?: OfficeSet) => !!s && !!s.user && s.password && s.token
const setLabel = (n: string, s?: OfficeSet) =>
  !s ? `Set ${n} · not in .env` : setReady(s) ? `Set ${n} · ${s.user}` : `Set ${n} · ${!s.user ? 'user' : !s.password ? 'password' : 'token'} missing in .env`
// Office box address: http(s)://host[:port]/name (no login in it)
const OFFICE_URL = /^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?\/[A-Za-z0-9._-]+$/
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const MONTH_DAYS: [BackupSettings['schedule']['monthlyDay'], string][] = [['last', 'Last day of the month'], ['first', 'First day of the month']]
const YEAR_DAYS: [BackupSettings['schedule']['yearlyDay'], string][] = [['dec31', '31 December'], ['jan1', '1 January']]
const box = 'rounded-xl p-3 ring-1 ring-gray-200'
const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
// Periodic backups run at fixed times from midnight (every 4 h = 00:00, 04:00 ...)
const periodicTimes = (h: number) => Array.from({ length: 24 / h }, (_, i) => `${String(i * h).padStart(2, '0')}:00`)
// Next fixed periodic time (a backup set for the same time runs together with it, so nothing is skipped)
function nextPeriodic(s: BackupSettings['schedule'], now = new Date()) {
  const slot = new Date(now)
  slot.setMinutes(0, 0, 0)
  slot.setHours(Math.floor(now.getHours() / s.intervalHours) * s.intervalHours + s.intervalHours)
  return slot
}
// "Weekly and monthly backups will be combined into 1 backup at 03:00." for every time shared by two or more backups
function sameTime(s: BackupSettings['schedule']) {
  const plans: [string, string][] = [
    ['yearly', s.yearlyAt],
    ['monthly', s.monthlyAt],
    ['weekly', s.weeklyAt],
    ['daily', s.nightlyAt],
    ['archive', s.archiveAt],
  ]
  const onSlot = (t: string) => t.endsWith(':00') && Number(t.slice(0, 2)) % s.intervalHours === 0
  const byTime = new Map<string, string[]>()
  for (const [name, at] of plans) byTime.set(at, [...(byTime.get(at) ?? []), name])
  const lines: string[] = []
  const night = (t: string) => (Number(t.slice(0, 2)) < 12 ? 24 : 0) * 60 + Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) // 19:00 … 04:30 in order
  for (const [at, names] of [...byTime].sort((a, b) => night(a[0]) - night(b[0]))) {
    const all = onSlot(at) ? [...names, 'periodic'] : names
    if (all.length < 2) continue
    const list = all.length === 2 ? all.join(' and ') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`
    lines.push(`${list[0].toUpperCase()}${list.slice(1)} backups will be combined into 1 backup at ${at}.`)
  }
  return lines
}
const nextLabel = (d: Date | null) => {
  if (!d) return '—'
  const today = new Date()
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)
  return d.toDateString() === today.toDateString() ? hhmm(d) : d.toDateString() === tomorrow.toDateString() ? `tomorrow ${hhmm(d)}` : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${hhmm(d)}`
}
const ROLE: Record<string, string> = { latest: 'Latest', periodic: 'Periodic', manual: 'Manual', daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly', archive: 'Archive' }
const ORDER = ['latest', 'yearly', 'monthly', 'weekly', 'daily', 'periodic', 'manual', 'archive']
// OK, but the archive was not (fully) included: shown in amber, not green
const warned = (r: BackupRun) => r.ok && !!r.results?.some((x) => x.archiveWarning)
const keptRoles = (r: BackupRun) => ORDER.filter((k) => r.results?.some((x) => x.keptAs?.includes(k)))
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '-')
const size = (b?: number) => (b === undefined ? '-' : b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} GB` : `${(b / 1024 ** 2).toFixed(1)} MB`)
const duration = (r: BackupRun) => {
  if (!r.endedAt) return '-'
  const s = Math.round((new Date(r.endedAt).getTime() - new Date(r.startedAt).getTime()) / 1000)
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`
}
// Each run remembers its interval, so old rows keep their label after the schedule changes
const PLAN_NAME: Record<string, string> = { yearly: 'Yearly', monthly: 'Monthly', weekly: 'Weekly', nightly: 'Daily', archive: 'Archive' }
const typeLabel = (r: BackupRun): string => {
  if (r.reason === 'manual') return r.kind === 'full' ? 'Manual (full)' : 'Manual'
  // Plans set for exactly the same time run as one backup: "Weekly + Daily + Periodic"
  const covers = r.covers?.length ? r.covers : [r.reason]
  return covers.map((c) => (c === 'scheduled' ? (covers.length > 1 ? 'Periodic' : `Periodic (every ${r.intervalHours ?? 4} h)`) : PLAN_NAME[c] ?? c)).join(' + ')
}
const field = 'w-full rounded-xl bg-gray-50 px-3 py-2.5 outline-none ring-1 ring-gray-200 focus:bg-white focus:ring-2 focus:ring-brand-200 disabled:text-gray-500'
const card = 'animate-fade-up rounded-xl bg-white p-4 shadow-sm ring-1 ring-black/5 md:p-5'
const btnMain = 'inline-flex items-center gap-2 rounded-full bg-brand-800 px-4 py-2.5 font-medium text-white hover:bg-brand-900 disabled:opacity-40'
const btnOutline = 'inline-flex items-center gap-2 rounded-full px-4 py-2 text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50 disabled:opacity-40'

// "About 29 backups, going back 1 year"
// "Approximately N backups saved, back to X." The oldest kept backup decides "back to": the row that
// reaches furthest back wins (e.g. 50 monthly = over 4 years, even with only 2 yearly).
// Weekly / monthly / yearly are their own runs, so the rows add up (the newest may overlap a little).
function keepSummary(k: BackupKeep, h: number, use?: BackupLocation['use']) {
  const manualAll = !!use?.manual && k.manual === NO_LIMIT
  const total = k.interval + k.daily + k.weekly + k.monthly + k.yearly + (use?.manual && !manualAll ? (k.manual ?? 0) : 0)
  const all = manualAll ? ' Plus every manual backup (no limit).' : ''
  if (!total) return manualAll ? 'Every manual backup is kept (no limit).' : 'No backups are kept.'
  const periodic = !use || use.quick
  const days = Math.max(periodic ? (k.interval * h) / 24 : 0, k.daily, k.weekly * 7, k.monthly * 30.44, k.yearly * 365.25)
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
  let back: string
  if (days === 0) return `Approximately ${total} backups saved (the latest manual ones).${all}` // only manual backups: no fixed time span
  if (days < 1) back = plural(Math.max(1, Math.round(days * 24)), 'hour')
  else if (days < 14) back = plural(Math.round(days), 'day')
  else if (days < 61) back = plural(Math.round(days / 7), 'week')
  else if (days < 360) back = plural(Math.round(days / 30.44), 'month')
  else {
    const years = Math.floor(days / 365.25)
    const months = Math.round((days - years * 365.25) / 30.44)
    back = months && months < 12 ? `${plural(years, 'year')} ${plural(months, 'month')}` : plural(years + (months >= 12 ? 1 : 0), 'year')
  }
  return `Approximately ${total} backups saved, back to ${back}.${all}`
}

function useToken() {
  const auth = useAuth()
  const token = useRef('')
  token.current = auth.user?.access_token ?? ''
  return () => token.current
}

export default function AdminBackupsPage() {
  const roles = useRoles()
  const isSuper = roles.includes('mail-super-admin')
  const getToken = useToken()
  const qc = useQueryClient()
  const { notify, fail } = useNotice()
  const confirm = useConfirm()
  const { data, isLoading, error } = useQuery({ queryKey: ['admin', 'backups'], queryFn: () => adminApi.backupInfo(getToken()), refetchInterval: 15_000 })
  // Archive time: a schedule change that now overlaps it gets a warning (super admin)
  const { data: archiveInfo } = useQuery({ queryKey: ['admin', 'archive'], queryFn: () => adminApi.archiveInfo(getToken()), enabled: isSuper, retry: false })
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState<{ title: string; changes: string[]; check: string; confirmText: string; run: () => Promise<unknown> } | null>(null)
  const [editing, setEditing] = useState<BackupLocation | 'new' | null>(null)
  const [checking, setChecking] = useState<string | null>(null) // name of the location whose folder is being checked

  const settings = data?.settings ?? null
  const full = isSuper && settings?.locations ? (settings as BackupSettings) : null
  const h = settings?.schedule.intervalHours ?? 4
  const history = data?.status.history ?? []
  const running = data?.status.running
  const last = history[0]

  async function act(action: () => Promise<unknown>, message: string) {
    setBusy(true)
    try {
      await action()
      await qc.invalidateQueries({ queryKey: ['admin', 'backups'] })
      notify(message)
      return true
    } catch (e) {
      fail(e)
      return false
    } finally {
      setBusy(false)
    }
  }
  const saveSettings = (next: BackupSettings, message: string) => act(() => adminApi.saveBackupSettings(getToken(), next), message)

  // Add / change folder / switch on. A location is only switched on AFTER the server confirmed its folder:
  //   1. save it switched off  2. wait (up to 30 s) for the folder check  3. OK → switch it on.
  // Wrong folder or no answer → it stays off. The default backup can't be off: it keeps its old settings instead.
  async function saveAndCheck(next: BackupSettings, loc: BackupLocation, message: string, previous: BackupSettings) {
    setBusy(true)
    const put = (x: BackupSettings) => adminApi.saveBackupSettings(getToken(), x)
    const withLoc = (on: boolean) => ({ ...next, locations: next.locations.map((x) => (x.id === loc.id ? { ...x, enabled: on } : x)) })
    const wantOn = loc.enabled
    try {
      const { savedAt } = await put(loc.isDefault ? next : withLoc(false))
      setChecking(loc.name)
      let result: LocationCheck | undefined
      const deadline = Date.now() + 30_000
      while (!result && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 1500))
        const c = (await adminApi.backupInfo(getToken())).checks
        if (c && Date.parse(c.checkedAt) >= Date.parse(savedAt) && c.locations[loc.id]?.path === loc.path) result = c.locations[loc.id]
      }
      const problem = !result ? "the server didn't answer the folder check in time" : result.ok ? '' : result.error
      if (loc.isDefault) {
        if (!problem) notify(`${message}. Folder checked: OK.`)
        else {
          await put(previous) // never leave the default backup on a folder that isn't confirmed
          fail(`Not saved: ${problem}. The default backup keeps its old settings.`)
        }
      } else if (problem) {
        fail(`${loc.name} is saved but switched off: ${problem}. Fix the folder or edit the location, then switch it on.`)
      } else if (wantOn) {
        await put(withLoc(true))
        notify(`${message}. Folder checked: OK.`)
      } else notify(`${message} (switched off). Folder checked: OK.`)
      return !problem
    } catch (e) {
      fail(e)
      return false
    } finally {
      await qc.invalidateQueries({ queryKey: ['admin', 'backups'] })
      setChecking(null)
      setBusy(false)
    }
  }

  async function backUpNow() {
    const ok = await confirm({ title: 'Back up now?', message: 'Mail keeps working while the backup runs. Afterwards, old backups beyond each location’s saved backups limit are removed.', confirmText: 'Back up now' })
    if (ok) await act(() => adminApi.runBackup(getToken(), 'quick'), 'Backup requested')
  }

  return (
    <AppLayout>
      <article className="min-w-0 flex-1 overflow-y-auto bg-gray-50 p-4 md:p-6">
        <div className="mx-auto max-w-5xl space-y-4">
          <div className="flex animate-fade-up items-center gap-3">
            <DatabaseBackup size={24} className="text-brand-800" />
            <h1 className="text-xl font-semibold">Backups</h1>
          </div>

          {error && <p className="rounded-xl bg-red-50 p-3 text-red-800">{error instanceof Error ? error.message : String(error)}</p>}
          {isLoading && <div className="h-32 animate-pulse rounded-xl bg-white shadow-sm ring-1 ring-black/5" />}
          {data && !settings && (
            <div className="flex gap-3 rounded-xl bg-amber-50 p-4 text-amber-900">
              <AlertTriangle size={20} className="mt-0.5 shrink-0" />
              <p>The backup timer has not run on the server yet. Install it first (Setup Guide, automatic backups).</p>
            </div>
          )}

          {settings && (
            <>
              {/* ---------- Status ---------- */}
              <section className={card}>
                {/* Phone: text first, the buttons below it (full width); wider screens: buttons on the right */}
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                  <div className="min-w-0 flex-1 space-y-1">
                    {/* Result on the first line, its date under it */}
                    {(() => {
                      const [icon, title, date, tone] = running
                        ? [<Loader2 key="i" size={20} className="animate-spin text-brand-700" />, 'Backup running', `Since ${when(running.startedAt)}`, 'text-gray-900']
                        : data?.runRequested
                          ? [<Loader2 key="i" size={20} className="animate-spin text-brand-700" />, 'Backup requested', 'Starting soon', 'text-gray-900']
                          : last && warned(last)
                            ? [<AlertTriangle key="i" size={20} className="text-amber-600" />, 'Last backup: Success, archive not included', when(last.startedAt), 'text-amber-800']
                          : last?.ok
                            ? [<CheckCircle2 key="i" size={20} className="text-green-600" />, 'Last backup: Success', when(last.startedAt), 'text-green-800']
                            : last
                              ? [<XCircle key="i" size={20} className="text-red-600" />, 'Last backup: Failed', when(last.startedAt), 'text-red-700']
                              : [null, 'No backup yet', '', 'text-gray-900']
                      return (
                        <div className="flex items-start gap-2">
                          <span className="mt-0.5 shrink-0">{icon}</span>
                          <div>
                            <div className={`font-semibold ${tone}`}>{title}</div>
                            {date && <div className="text-sm text-gray-600">{date}</div>}
                          </div>
                        </div>
                      )
                    })()}
                    {isSuper && last && !last.ok && <p className="text-sm text-red-700">{last.error}</p>}
                    <p className="text-sm text-gray-600">
                      Next periodic backup: <span className="font-medium text-gray-900">{nextLabel(nextPeriodic(settings.schedule))}</span> · every {h} hours, daily
                      backup at {settings.schedule.nightlyAt}, plus weekly, monthly and yearly backups
                    </p>
                  </div>
                  <div className="flex gap-2 *:flex-1 *:justify-center sm:shrink-0 sm:*:flex-none">
                    <button disabled={busy || !!running || data?.runRequested} className={btnMain} onClick={backUpNow}>
                      <Play size={16} /> Back up now
                    </button>
                    {isSuper && (
                      <button
                        disabled={busy || !!running || data?.runRequested}
                        className="inline-flex items-center gap-2 rounded-full px-4 py-2.5 text-red-700 ring-1 ring-red-200 hover:bg-red-50 disabled:opacity-40"
                        onClick={() =>
                          setReview({
                            title: 'Run a full backup now?',
                            changes: [
                              'Mail, sign-in and the web app stop working until the backup is finished (up to a few minutes).',
                              'Use it before an upgrade or a big change. It also removes old backups beyond each location’s saved backups limit.',
                            ],
                            check: 'I understand that mail stops until the backup is finished.',
                            confirmText: 'Run full backup',
                            run: () => act(() => adminApi.runBackup(getToken(), 'full'), 'Full backup requested'),
                          })
                        }
                      >
                        Full backup
                      </button>
                    )}
                  </div>
                </div>
              </section>

              {/* ---------- Schedule ---------- */}
              {full && <ScheduleCard settings={full} busy={busy} onSave={(next, changes) =>
                setReview({
                  title: 'Change the backup schedule?',
                  changes: [...changes, ...(archiveInfo?.settings.active ? overlapLines(archiveInfo.settings.runAt, next.schedule) : [])],
                  check: 'I understand the consequences.',
                  confirmText: 'Save schedule',
                  run: () => saveSettings(next, 'Schedule saved'),
                })
              } />}

              {/* ---------- Locations ---------- */}
              {full && (
                <section className={card}>
                  <div className="mb-3 flex flex-wrap items-center gap-3">
                    <h2 className="font-semibold">Backup locations</h2>
                    <button className={`${btnOutline} ml-auto`} onClick={() => setEditing('new')}>
                      <Plus size={16} /> Add location
                    </button>
                  </div>
                  <div className="space-y-2">
                    {full.locations.map((l) => (
                      <div key={l.id} className={`flex flex-col gap-2 rounded-xl p-3 ring-1 sm:flex-row sm:items-center sm:gap-3 ${l.enabled ? 'ring-gray-200' : 'bg-gray-50 ring-gray-100'}`}>
                        <div className="flex min-w-0 flex-1 items-start gap-3">
                        <HardDrive size={20} className={`mt-0.5 shrink-0 ${l.enabled ? 'text-brand-800' : 'text-gray-400'}`} />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2 font-medium">
                            {l.name}
                            {l.isDefault && <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-normal text-gray-600">Default</span>}
                            {l.type === 'office' && <span className="rounded-full bg-brand-50 px-2 py-0.5 text-xs font-normal text-brand-800">Office box · add-only</span>}
                            {!l.enabled && <span className="text-sm font-normal text-gray-500">(off)</span>}
                          </div>
                          <div className="break-all font-mono text-xs text-gray-500 sm:truncate">
                            {l.path}
                            {l.type === 'office' && <span className="font-sans"> · login set {l.loginSet ?? 1}{data?.officeboxSets?.[String(l.loginSet ?? 1)]?.user ? ` (${data.officeboxSets[String(l.loginSet ?? 1)].user})` : ''}</span>}
                          </div>
                          <FolderStatus check={data?.checks?.locations[l.id]} path={l.path} office={l.type === 'office'} />
                          {l.type === 'office' && <OfficeCleanup report={data?.officeReports?.[l.id]} at={l.cleanupAt ?? '23:30'} />}
                          <div className="mt-1 flex flex-wrap gap-1.5">
                            {USE.filter((u) => l.use[u.key]).map((u) => (
                              <span key={u.key} className="rounded-full bg-brand-50 px-2 py-0.5 text-xs text-brand-900">
                                {u.label(h)}
                              </span>
                            ))}
                            {l.use.archive && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-900">+ Archive</span>}
                          </div>
                          <div className="mt-1 text-xs text-gray-500">{keepSummary(l.keep, h, l.use)}</div>
                        </div>
                        </div>
                        <div className="flex shrink-0 items-center justify-end gap-1">
                        {!l.isDefault && <Switch
                          label={`${l.name} on or off`}
                          checked={l.enabled}
                          disabled={busy}
                          onChange={(on) =>
                            setReview({
                              title: on ? `Switch on ${l.name}?` : `Switch off ${l.name}?`,
                              changes: [
                                on
                                  ? `Backups are written to ${l.path} again. The folder must exist on the server.`
                                  : `No new backups are written to ${l.path}. The backups already there stay, but get older every day.`,
                              ],
                              check: 'I understand the consequences.',
                              confirmText: on ? 'Switch on' : 'Switch off',
                              run: () => {
                                const next = { ...full, locations: full.locations.map((x) => (x.id === l.id ? { ...x, enabled: on } : x)) }
                                return on ? saveAndCheck(next, { ...l, enabled: true }, `${l.name} switched on`, full) : saveSettings(next, `${l.name} switched off`)
                              },
                            })
                          }
                        />}
                        <button className="rounded-full p-2 text-gray-600 hover:bg-gray-100" title="Edit" onClick={() => setEditing(l)}>
                          <Pencil size={18} />
                        </button>
                        {!l.isDefault && <button
                          className="rounded-full p-2 text-gray-500 hover:bg-red-50 hover:text-red-700"
                          title="Delete"
                          onClick={() =>
                            setReview({
                              title: `Delete location ${l.name}?`,
                              changes: [
                                `No new backups are written to ${l.path}.`,
                                'The backups already in that folder are NOT erased. Restoring them later needs this folder and the backup password.',
                              ],
                              check: 'I understand the consequences.',
                              confirmText: 'Delete location',
                              run: () => saveSettings({ ...full, locations: full.locations.filter((x) => x.id !== l.id) }, `${l.name} removed`),
                            })
                          }
                        >
                          <Trash2 size={18} />
                        </button>}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* ---------- Notifications ---------- */}
              {full && (
                <section className={card}>
                  <h2 className="mb-3 font-semibold">Notifications</h2>
                  <div className="space-y-2">
                    {(
                      [
                        ['report', 'Daily report', 'One email at 07:00 to every super admin: all backups of the last 24 hours, OK or failed.'],
                        ['alert', 'Alert when a backup fails', 'An email right away to every super admin, for every failed backup.'],
                      ] as const
                    ).map(([key, label, hint]) => (
                      <div key={key} className="flex items-center justify-between gap-4 rounded-xl px-3 py-3 ring-1 ring-gray-100">
                        <div>
                          <div className="font-medium">{label}</div>
                          <div className="text-sm text-gray-500">{hint}</div>
                        </div>
                        <Switch
                          label={label}
                          checked={full.notify[key]}
                          disabled={busy}
                          onChange={(on) => act(() => adminApi.saveBackupNotify(getToken(), { ...full.notify, [key]: on }), `${label}: ${on ? 'on' : 'off'}`)}
                        />
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* ---------- History ---------- */}
              <HistoryCard history={history} hours={h} isSuper={isSuper} locations={full?.locations ?? []} />
            </>
          )}
        </div>
      </article>

      <ReviewDialog review={review} busy={busy} onClose={() => setReview(null)} />
      {checking &&
        createPortal(
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/30 p-4" role="alert" aria-busy="true">
            <div className="flex max-w-sm items-center gap-4 rounded-2xl bg-white p-6 shadow-xl">
              <Loader2 size={28} className="shrink-0 animate-spin text-brand-800" />
              <div>
                <div className="font-semibold">Checking the folder…</div>
                <div className="text-sm text-gray-600">Making sure {checking} can be written to on the server. This takes a few seconds.</div>
              </div>
            </div>
          </div>,
          document.body,
        )}
      {full && (
        <LocationDialog
          location={editing}
          settings={full}
          sets={data?.officeboxSets ?? {}}
          onClose={() => setEditing(null)}
          onSave={(loc, changes) => {
            const exists = full.locations.some((x) => x.id === loc.id)
            const next = { ...full, locations: exists ? full.locations.map((x) => (x.id === loc.id ? loc : x)) : [...full.locations, loc] }
            setEditing(null)
            setReview({
              title: exists ? `Save changes to ${loc.name}?` : `Add location ${loc.name}?`,
              changes,
              check: 'I understand the consequences.',
              confirmText: exists ? 'Save location' : 'Add location',
              // A new location or a new folder gets checked right away; other edits just save
              run: () =>
                !exists || full.locations.find((x) => x.id === loc.id)?.path !== loc.path
                  ? saveAndCheck(next, loc, exists ? `${loc.name} saved` : `${loc.name} added`, full)
                  : saveSettings(next, `${loc.name} saved`),
            })
          }}
        />
      )}
    </AppLayout>
  )
}

// Can the server use this location's folder? (checked by the runner on the server)
function FolderStatus({ check, path, office }: { check?: LocationCheck; path: string; office?: boolean }) {
  if (!check || check.path !== path)
    return (
      <div className="mt-1 inline-flex items-center gap-1 text-xs text-gray-500">
        <Loader2 size={12} className="animate-spin" /> {office ? 'Checking the office box…' : 'Checking folder…'}
      </div>
    )
  // found: its backup set is there. Not found yet = a new location (the set is made at the first backup)
  return check.ok ? (
    <div className="mt-1 inline-flex items-center gap-1 text-xs text-green-700">
      <CheckCircle2 size={12} /> {office ? 'Office box reachable' : 'Folder OK'}
      {check.found === true && ' · backups found'}
      {check.found === false && <span className="text-gray-500"> · no backup set yet (made at the first backup)</span>}
    </div>
  ) : (
    <div className="mt-1 flex items-start gap-1 text-xs text-red-700">
      <AlertTriangle size={12} className="mt-0.5 shrink-0" /> {check.error}
    </div>
  )
}

// The office box cleans up itself (add-only): its last report
function OfficeCleanup({ report, at }: { report?: OfficeReport; at: string }) {
  if (!report) return <div className="mt-1 text-xs text-gray-500">Cleanup by the office box at {at}: no report yet</div>
  return report.ok ? (
    <div className="mt-1 text-xs text-gray-600">
      Cleanup by the office box at {at} · last {when(report.at)}: kept {report.kept ?? 0}, removed {report.removed ?? 0}
      {report.repoSize !== undefined ? ` · ${size(report.repoSize)}` : ''}
    </div>
  ) : (
    <div className="mt-1 flex items-start gap-1 text-xs text-red-700">
      <AlertTriangle size={12} className="mt-0.5 shrink-0" /> Office box cleanup failed {when(report.at)}: {report.error}
    </div>
  )
}

// ---------------------------------------------------------------- Schedule

function ScheduleCard({ settings, busy, onSave }: { settings: BackupSettings; busy: boolean; onSave: (next: BackupSettings, changes: string[]) => void }) {
  const [draft, setDraft] = useState(settings.schedule)
  const [base, setBase] = useState(settings.schedule)
  if (JSON.stringify(base) !== JSON.stringify(settings.schedule)) {
    setBase(settings.schedule)
    setDraft(settings.schedule)
  }
  const changed = JSON.stringify(draft) !== JSON.stringify(settings.schedule)
  const a = settings.schedule
  const changes: string[] = []
  if (draft.intervalHours > a.intervalHours) changes.push(`Periodic backup every ${draft.intervalHours} hours instead of ${a.intervalHours}: if the server fails, up to ${draft.intervalHours} hours of mail can be lost.`)
  if (draft.intervalHours < a.intervalHours) changes.push(`Periodic backup every ${draft.intervalHours} hours instead of ${a.intervalHours}: more backups, more disk space and more work for the server.`)
  if (draft.intervalHours !== a.intervalHours) {
    const n = settings.locations.find((l) => l.isDefault)?.keep.interval ?? 0
    changes.push(`Periodic backups run every ${draft.intervalHours} hour${draft.intervalHours > 1 ? 's' : ''} at fixed times (${draft.intervalHours === 1 ? 'every full hour' : periodicTimes(draft.intervalHours).join(', ')}).`)
    changes.push(`The default backup keeps the latest ${n} periodic backups: that now covers about ${n * draft.intervalHours} hours instead of ${n * a.intervalHours}. Old history rows keep their label.`)
  }
  if (draft.nightlyAt !== a.nightlyAt) changes.push(`The daily backup moves to ${draft.nightlyAt}${draft.nightlyPause ? '. Mail stops for up to a few minutes at that time.' : '.'}`)
  if (a.nightlyPause && !draft.nightlyPause) changes.push('Mail no longer stops during the daily backup: no break for users, but the copy is slightly less reliable.')
  if (!a.nightlyPause && draft.nightlyPause) changes.push(`Mail stops for up to a few minutes every night at ${draft.nightlyAt}.`)
  if ((draft.archiveAt ?? '03:00') !== (a.archiveAt ?? '03:00')) changes.push(`The archive backup moves to ${draft.archiveAt}. Mail keeps working.`)
  const dayName = { weekly: (v: number) => WEEKDAYS.at(v - 1), monthly: (v: string) => `the ${v} day of the month`, yearly: (v: string) => (v === 'jan1' ? '1 January' : '31 December') }
  for (const t of ['weekly', 'monthly', 'yearly'] as const) {
    const name = `The ${t} backup`
    if (draft[`${t}Day`] !== a[`${t}Day`]) changes.push(`${name} runs on ${(dayName[t] as (v: unknown) => string)(draft[`${t}Day`])} from now on. Backups already saved stay until they pass the saved backups limit.`)
    if (draft[`${t}At`] !== a[`${t}At`]) changes.push(`${name} moves to ${draft[`${t}At`]}${draft[`${t}Pause`] ? '. Mail stops for up to a few minutes at that time.' : '.'}`)
    if (a[`${t}Pause`] && !draft[`${t}Pause`]) changes.push(`Mail no longer stops during the ${t} backup: no break for users, but the copy is slightly less reliable.`)
    if (!a[`${t}Pause`] && draft[`${t}Pause`]) changes.push(`Mail stops for up to a few minutes during the ${t} backup at ${draft[`${t}At`]}.`)
  }

  return (
    <section className={card}>
      <h2 className="mb-3 font-semibold">Schedule</h2>
      {/* Each backup time in its own box */}
      <div className="grid gap-3 sm:grid-cols-3">
        <div className={box}>
          <label className="block">
            <span className="block text-sm font-medium">Periodic backup every</span>
            <span className="mb-2 block text-xs text-gray-500">All day at fixed times, mail keeps working</span>
            <select className={`${field} cursor-pointer`} value={draft.intervalHours} onChange={(e) => setDraft({ ...draft, intervalHours: Number(e.target.value) })}>
              {INTERVALS.map((n) => (
                <option key={n} value={n}>
                  {n} hour{n > 1 ? 's' : ''}
                </option>
              ))}
            </select>
          </label>
          <p className="mt-2 text-xs text-gray-500">
            Runs at {draft.intervalHours === 1 ? '00:00, 01:00, 02:00 … 23:00' : periodicTimes(draft.intervalHours).join(', ')}.
          </p>
        </div>
        <div className={box}>
          <label className="block">
            <span className="block text-sm font-medium">Daily backup at</span>
            <span className="mb-2 block text-xs text-gray-500">Once a night, 19:00 to 04:30</span>
            {/* Own 24-hour list: the browser's time picker follows the computer's AM/PM setting */}
            <select className={`${field} cursor-pointer`} value={draft.nightlyAt} onChange={(e) => setDraft({ ...draft, nightlyAt: e.target.value })}>
              {(TIMES.includes(draft.nightlyAt) ? TIMES : [draft.nightlyAt, ...TIMES]).map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>
          <div className="mt-3 flex items-center justify-between gap-3 border-t border-gray-100 pt-3">
            <div>
              <div className="text-sm font-medium">Stop mail during the daily backup</div>
              <div className="text-xs text-gray-500">Up to a few minutes. Gives the most reliable copy.</div>
            </div>
            <Switch label="Stop mail during the daily backup" checked={draft.nightlyPause} onChange={(v) => setDraft({ ...draft, nightlyPause: v })} />
          </div>
        </div>
        <div className={box}>
          <label className="block">
            <span className="block text-sm font-medium">Archive backup at</span>
            <span className="mb-2 block text-xs text-gray-500">Once a night, mail keeps working</span>
            <select className={`${field} cursor-pointer`} value={draft.archiveAt ?? '03:00'} onChange={(e) => setDraft({ ...draft, archiveAt: e.target.value })}>
              {(TIMES.includes(draft.archiveAt ?? '03:00') ? TIMES : [draft.archiveAt, ...TIMES]).map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>
          <p className="mt-2 text-xs text-gray-500">For locations with "Back up the archive here" on.</p>
        </div>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        {(
          [
            ['Weekly backup', 'Once a week, at night', 'weekly'],
            ['Monthly backup', 'Once a month, at night', 'monthly'],
            ['Yearly backup', 'Once a year, at night', 'yearly'],
          ] as const
        ).map(([label, hint, kind]) => (
          <div key={kind} className={box}>
            <span className="block text-sm font-medium">{label}</span>
            <span className="mb-2 block text-xs text-gray-500">{hint}</span>
            {/* Day (takes the free space) + time (fixed width) */}
            <div className="flex gap-2">
              {kind === 'weekly' && (
                <select aria-label="Day of the week" className={`${field} min-w-0 flex-1 cursor-pointer`} value={draft.weeklyDay} onChange={(e) => setDraft({ ...draft, weeklyDay: Number(e.target.value) })}>
                  {WEEKDAYS.map((d, i) => (
                    <option key={d} value={i + 1}>
                      {d}
                    </option>
                  ))}
                </select>
              )}
              {kind === 'monthly' && (
                <select aria-label="Day of the month" className={`${field} min-w-0 flex-1 cursor-pointer`} value={draft.monthlyDay} onChange={(e) => setDraft({ ...draft, monthlyDay: e.target.value as typeof draft.monthlyDay })}>
                  {MONTH_DAYS.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              )}
              {kind === 'yearly' && (
                <select aria-label="Day of the year" className={`${field} min-w-0 flex-1 cursor-pointer`} value={draft.yearlyDay} onChange={(e) => setDraft({ ...draft, yearlyDay: e.target.value as typeof draft.yearlyDay })}>
                  {YEAR_DAYS.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              )}
              <select
                aria-label={`${label} time`}
                className="w-24 shrink-0 cursor-pointer rounded-xl bg-gray-50 px-3 py-2.5 outline-none ring-1 ring-gray-200 focus:bg-white focus:ring-2 focus:ring-brand-200"
                value={draft[`${kind}At`]}
                onChange={(e) => setDraft({ ...draft, [`${kind}At`]: e.target.value })}
              >
                {(TIMES.includes(draft[`${kind}At`]) ? TIMES : [draft[`${kind}At`], ...TIMES]).map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
            <div className="mt-3 flex items-center justify-between gap-3 border-t border-gray-100 pt-3">
              <div className="text-sm">Stop mail during the {kind} backup</div>
              <Switch label={`Stop mail during the ${kind} backup`} checked={draft[`${kind}Pause`]} onChange={(v) => setDraft({ ...draft, [`${kind}Pause`]: v })} />
            </div>
          </div>
        ))}
      </div>
      {/* Only when two or more backups are set for exactly the same time */}
      {sameTime(draft).map((line) => (
        <p key={line} className="mt-2 text-xs text-gray-500">
          {line}
        </p>
      ))}
      <div className="mt-4 flex justify-end gap-2">
        {changed && (
          <button className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={() => setDraft(settings.schedule)}>
            Undo changes
          </button>
        )}
        <button disabled={!changed || busy} className={btnMain} onClick={() => onSave({ ...settings, schedule: draft }, changes)}>
          <Save size={16} /> Save schedule
        </button>
      </div>
    </section>
  )
}

// ---------------------------------------------------------------- Location add / edit

const EMPTY: Omit<BackupLocation, 'id'> = {
  name: '',
  path: '',
  type: 'folder',
  cleanupAt: '23:30',
  loginSet: 1,
  enabled: true,
  use: { quick: false, nightly: true, weekly: true, monthly: true, yearly: true, manual: true },
  keep: { interval: 1, daily: 7, weekly: 4, monthly: 12, yearly: 0, archive: 7, manual: 3 },
}

function LocationDialog({
  location,
  settings,
  sets,
  onClose,
  onSave,
}: {
  location: BackupLocation | 'new' | null
  settings: BackupSettings
  sets: Record<string, OfficeSet>
  onClose: () => void
  onSave: (loc: BackupLocation, changes: string[]) => void
}) {
  const h = settings.schedule.intervalHours
  const [form, setForm] = useState<BackupLocation | null>(null)
  const lastKeep = useRef<Partial<BackupKeep>>({}) // a row switched off and on again gets its number back
  const [key, setKey] = useState<string | null>(null)
  const k = location === null ? null : location === 'new' ? 'new' : location.id
  if (k !== key) {
    setKey(k)
    setForm(location === null ? null : location === 'new' ? { ...EMPTY, id: `loc-${Date.now().toString(36)}` } : structuredClone(location))
  }
  const before = location && location !== 'new' ? location : null
  const err =
    form && !form.name.trim()
      ? 'Give the location a name.'
      : form && form.type === 'office' && !OFFICE_URL.test(form.path.trim())
        ? 'Office box address: like http://10.8.0.2:8000/mail (the login is in .env, not here)'
      : form && form.type === 'office' && !setReady(sets[String(form.loginSet ?? 1)])
        ? `Login set ${form.loginSet ?? 1} is not complete in .env: it needs OFFICEBOX_${form.loginSet ?? 1}_USER, _PASSWORD and _TOKEN.`
      : form && form.type !== 'office' && !/^\/[A-Za-z0-9._\-/]+$/.test(form.path.trim())
        ? 'Folder must be a full path on the server without spaces, e.g. /mnt/backup-disk/restic-repo'
        : form && settings.locations.some((x) => x.id !== form.id && x.path === form.path.trim())
          ? 'Another location already uses this folder / address.'
          : form && !Object.values(form.use).some(Boolean)
            ? 'Tick at least one type of backup.'
            : form && KEEP_ROWS.some((r) => form.keep[r.key] < keepMin(form.isDefault, r.key))
              ? 'Backup limit: the default backup needs at least 1 periodic and 1 daily backup.'
              : form && KEEP_ROWS.every((r) => effectiveKeep(form)[r.key] === 0)
                ? 'Backup limit: check at least one kind.'
                : ''

  function changes(f: BackupLocation): string[] {
    const out: string[] = []
    if (!before && f.type === 'office') {
      out.push(`New backup set on the office box at ${f.path}. The mail server can only ADD backups there; the office box deletes old ones itself every night at ${f.cleanupAt}, with the limit below. The first backup copies everything and takes longer.`)
      return out
    }
    if (!before) {
      out.push(`New backup set in ${f.path}. The folder must exist on the server (for example the second disk, mounted); it is checked right after saving, and the location is only switched on once the folder is confirmed. The first backup there copies everything and takes longer.`)
      return out
    }
    if (f.type === 'office' && (before.cleanupAt ?? '23:30') !== f.cleanupAt) out.push(`The office box cleans up at ${f.cleanupAt} instead of ${before.cleanupAt ?? '23:30'}.`)
    if (f.type === 'office' && (before.loginSet ?? 1) !== f.loginSet)
      out.push(`Login set ${before.loginSet ?? 1} → ${f.loginSet}: backups use that login, and only the office box with OFFICEBOX_${f.loginSet}_TOKEN cleans this location up.`)
    if (before.path !== f.path) out.push(`Folder changes to ${f.path}: a NEW backup set starts there. Backups in ${before.path} are not moved or deleted; restoring them needs the old folder.`)
    for (const u of USE) {
      if (before.use[u.key] && !f.use[u.key]) out.push(`${u.label(h)} backups no longer go to ${f.name}.`)
      if (!before.use[u.key] && f.use[u.key]) out.push(`${u.label(h)} backups also go to ${f.name}.`)
    }
    if (before.use.archive && !f.use.archive) out.push(`The archive is no longer backed up to ${f.name}. If no other location backs it up, the archive has no backup.`)
    if (!before.use.archive && f.use.archive) out.push(`The archive is also backed up to ${f.name}, once a day at ${settings.schedule.archiveAt ?? '03:00'}. The first time copies the whole archive and takes longer.`)
    if (f.use.manual && f.keep.manual === NO_LIMIT && before.keep.manual !== NO_LIMIT) out.push('Manual backups: no limit. They are never deleted automatically; they stay until you set a limit again.')
    const fewer = KEEP_ROWS.filter((r) => f.keep[r.key] < before.keep[r.key]).map((r) => `${r.label(h)} ${showNum(before.keep[r.key])} → ${showNum(f.keep[r.key])}`)
    if (fewer.length) out.push(`Fewer saved backups (${fewer.join(', ')}): older backups beyond the new limit are DELETED FOR GOOD at the next daily or manual backup.`)
    if (KEEP_ROWS.some((r) => f.keep[r.key] > before.keep[r.key] && !(r.key === 'manual' && f.keep.manual === NO_LIMIT))) out.push('More saved backups: uses more disk space.')
    if (before.name !== f.name) out.push(`Renamed to ${f.name}.`)
    if (!out.length) out.push('No change.')
    return out
  }

  return (
    <Dialog open={!!location} title={location === 'new' ? 'Add backup location' : `Edit ${before?.name ?? ''}`} onClose={onClose}>
      {form && (
        <div className="space-y-4">
          <label className="block">
            <span className="mb-1 block text-sm text-gray-600">Name</span>
            <input className={field} placeholder="e.g. Second disk" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          {!form.isDefault && !before && (
            <div>
              <span className="mb-1 block text-sm text-gray-600">Where</span>
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ['folder', 'Folder on this server'],
                    ['office', 'Office box (network)'],
                  ] as const
                ).map(([t, label]) => (
                  <label key={t} className={`flex cursor-pointer items-center gap-2 rounded-full px-3 py-1.5 ring-1 ${(form.type ?? 'folder') === t ? 'bg-brand-50 text-brand-900 ring-brand-200' : 'ring-gray-200'}`}>
                    <input type="radio" name="loc-type" className="accent-brand-800" checked={(form.type ?? 'folder') === t} onChange={() => setForm({ ...form, type: t, path: '' })} />
                    {label}
                  </label>
                ))}
              </div>
            </div>
          )}
          {form.type === 'office' ? (
            <>
              <label className="block">
                <span className="mb-1 block text-sm text-gray-600">Office box address</span>
                <input className={`${field} font-mono text-sm`} placeholder="e.g. http://10.8.0.2:8000/mail" value={form.path} onChange={(e) => setForm({ ...form, path: e.target.value })} />
                <span className="mt-1 block text-xs text-gray-500">Add-only: the mail server can add backups there but never delete them.</span>
              </label>
              <label className="block">
                <span className="mb-1 block text-sm text-gray-600">Login</span>
                <select className={`${field} cursor-pointer`} value={form.loginSet ?? 1} onChange={(e) => setForm({ ...form, loginSet: Number(e.target.value) })}>
                  {[...new Set([...Object.keys(sets), String(form.loginSet ?? 1)])]
                    .sort((a, b) => Number(a) - Number(b))
                    .map((n) => (
                      <option key={n} value={n} disabled={!setReady(sets[n])}>
                        {setLabel(n, sets[n])}
                      </option>
                    ))}
                </select>
                <span className="mt-1 block text-xs text-gray-500">From .env: OFFICEBOX_&lt;n&gt;_USER, _PASSWORD and _TOKEN, one set per office box. The office box uses the same token in its cleanup.env.</span>
              </label>
              <label className="block">
                <span className="mb-1 block text-sm text-gray-600">Cleanup on the office box at</span>
                <select className={`${field} w-28 cursor-pointer`} value={form.cleanupAt ?? '23:30'} onChange={(e) => setForm({ ...form, cleanupAt: e.target.value })}>
                  {TIMES.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
                <span className="mt-1 block text-xs text-gray-500">The office box deletes old backups itself at this time, with the limit below.</span>
              </label>
            </>
          ) : (
            <label className="block">
              <span className="mb-1 block text-sm text-gray-600">Folder on the server</span>
              <input className={`${field} font-mono text-sm`} placeholder="e.g. /mnt/backup-disk/restic-repo" value={form.path} onChange={(e) => setForm({ ...form, path: e.target.value })} />
            </label>
          )}
          <div>
            <span className="block text-sm text-gray-600">Receives these backups</span>
            {form.isDefault && <span className="mb-1 block text-xs text-amber-700">The default backup always receives periodic and daily backups.</span>}
            <div className="mt-1 flex flex-wrap gap-2">
              {USE.map((u) => {
                const locked = !!form.isDefault && (u.key === 'quick' || u.key === 'nightly')
                return (
                  <label
                    key={u.key}
                    className={`flex items-center gap-2 rounded-full px-3 py-1.5 ring-1 ${locked ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'} ${form.use[u.key] ? 'bg-brand-50 text-brand-900 ring-brand-200' : 'ring-gray-200'}`}
                  >
                    <input
                      type="checkbox"
                      className="accent-brand-800"
                      disabled={locked}
                      checked={locked || !!form.use[u.key]}
                      onChange={(e) => {
                        const on = e.target.checked
                        // Archive goes with the Daily backup: ticking it ticks Daily, unticking Daily unticks it
                        const use = { ...form.use, [u.key]: on }
                        // Manual ticked again: start with its limit (3), not "no limit"
                        const keep = u.key === 'manual' && on && !form.keep.manual ? { ...form.keep, manual: lastKeep.current.manual || DEFAULT_KEEP.manual } : form.keep
                        setForm({ ...form, use, keep })
                      }}
                    />
                    {u.label(h)}
                  </label>
                )
              })}
            </div>
          </div>
          <label className="flex cursor-pointer items-start justify-between gap-3 rounded-xl p-3 ring-1 ring-gray-200">
            <span>
              <span className="block text-sm font-medium text-gray-700">Back up the archive here</span>
              <span className="block text-xs text-gray-500">Copies the archived emails to this location once a day, at {settings.schedule.archiveAt ?? '03:00'}.</span>
            </span>
            <Switch
              checked={!!form.use.archive}
              onChange={(on) => setForm({ ...form, use: { ...form.use, archive: on }, keep: { ...form.keep, archive: on ? form.keep.archive || 7 : form.keep.archive } })}
              label="Back up the archive here"
            />
          </label>
          <div>
            <span className="block text-sm text-gray-600">Set a limit for backup</span>
            <span className="mb-2 block text-xs text-amber-700">
              Check to set total limit for the backup.
            </span>
            <div className="space-y-2">
              {KEEP_ROWS.filter((r) => rowShown(form.use, r.key)).map((r) => {
                const on = form.keep[r.key] > 0 && form.keep[r.key] !== NO_LIMIT
                const locked = rowLocked(form.isDefault, r.key)
                const label = r.label(h)
                return (
                  <div key={r.key} className="flex items-center gap-3">
                    <label className={`flex flex-1 items-center gap-2 text-sm ${locked ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
                      <input
                        type="checkbox"
                        className="size-4 accent-brand-700"
                        checked={on}
                        disabled={locked}
                        title={
                          locked
                            ? r.key === 'archive'
                              ? 'Always on while the archive is backed up here'
                              : 'Always on for the default backup'
                            : r.key === 'manual'
                              ? on
                                ? 'Uncheck: keep every manual backup (no limit)'
                                : 'Check: keep only the latest manual backups'
                              : on
                                ? 'Stop keeping this kind'
                                : 'Keep this kind'
                        }
                        onChange={(e) => {
                          if (!e.target.checked) lastKeep.current[r.key] = form.keep[r.key]
                          const off = r.key === 'manual' ? NO_LIMIT : 0 // manual unchecked = no limit
                          setForm({ ...form, keep: { ...form.keep, [r.key]: e.target.checked ? lastKeep.current[r.key] || DEFAULT_KEEP[r.key] || 1 : off } })
                        }}
                      />
                      <span className={on ? '' : 'text-gray-400'}>
                        {label}
                        {r.key === 'interval' && form.use.quick && on && (
                          <button
                            type="button"
                            className="ml-2 text-xs text-brand-800 underline-offset-2 hover:underline"
                            title={`Every periodic backup of the last 7 days (${weekOf(h)} at every ${h} hours)`}
                            onClick={(e) => {
                              e.preventDefault()
                              setForm({ ...form, keep: { ...form.keep, interval: weekOf(h) } })
                            }}
                          >
                            Set to 1 week
                          </button>
                        )}
                      </span>
                    </label>
                    <span className={`text-xs ${on ? 'text-gray-500' : 'text-gray-300'}`}>keep up to</span>
                    <input
                      type="number"
                      min={on ? 1 : 0}
                      disabled={!on}
                      aria-label={`${label}: keep up to`}
                      className="w-20 rounded-xl bg-gray-50 px-3 py-2 text-right outline-none ring-1 ring-gray-200 focus:bg-white focus:ring-2 focus:ring-brand-200 disabled:cursor-not-allowed disabled:text-gray-300"
                      value={on ? form.keep[r.key] : ''}
                      placeholder={r.key === 'manual' ? 'No limit' : '—'}
                      onChange={(e) => setForm({ ...form, keep: { ...form.keep, [r.key]: Math.max(1, Number(e.target.value) || 1) } })}
                    />
                  </div>
                )
              })}
              {!KEEP_ROWS.some((r) => rowShown(form.use, r.key)) && <p className="text-sm text-gray-500">Choose which backups this location receives first.</p>}
            </div>
            <p className="mt-2 text-xs text-gray-600">{keepSummary(effectiveKeep(form), h, form.use)}</p>
          </div>
          {err && <p className="text-sm text-red-700">{err}</p>}
          <div className="flex justify-end gap-2">
            <button className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={onClose}>
              Cancel
            </button>
            <button disabled={!!err} className={btnMain} onClick={() => {
                // The default backup always keeps periodic + daily
                const use = form.isDefault ? { ...form.use, quick: true, nightly: true } : form.use
                const f = { ...form, name: form.name.trim(), path: form.path.trim(), use, keep: effectiveKeep({ use, keep: form.keep }) } // hidden rows are saved as 0
                onSave(f, changes(f))
              }}>
              Continue
            </button>
          </div>
        </div>
      )}
    </Dialog>
  )
}

// ---------------------------------------------------------------- Consequences + "I understand"

export type Review = { title: string; changes: string[]; check: string; confirmText: string; run: () => Promise<unknown> }
// (also used by Admin › Archive)
export function ReviewDialog({
  review,
  busy,
  onClose,
}: {
  review: Review | null
  busy: boolean
  onClose: () => void
}) {
  const [understood, setUnderstood] = useState(false)
  const [title, setTitle] = useState<string | null>(null)
  if ((review?.title ?? null) !== title) {
    setTitle(review?.title ?? null)
    setUnderstood(false)
  }
  return (
    <Dialog open={!!review} title={review?.title ?? ''} onClose={onClose}>
      {review && (
        <div className="space-y-4">
          <div className="flex gap-3 rounded-xl bg-red-50 p-3 text-red-900">
            <AlertTriangle size={20} className="mt-0.5 shrink-0" />
            <ul className="list-disc space-y-1 pl-4 text-sm">
              {review.changes.map((c, i) => (
                <li key={i}>{c}</li>
              ))}
            </ul>
          </div>
          <label className="flex cursor-pointer items-start gap-3 rounded-xl p-2 ring-1 ring-gray-200">
            <input type="checkbox" className="mt-1 h-4 w-4 shrink-0 accent-red-700" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
            <span className="font-medium">{review.check}</span>
          </label>
          <div className="flex justify-end gap-2">
            <button className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={onClose}>
              Cancel
            </button>
            <button
              disabled={!understood || busy}
              className="rounded-full bg-red-600 px-5 py-2.5 font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-40"
              onClick={async () => {
                const run = review.run
                onClose()
                await run()
              }}
            >
              {review.confirmText}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  )
}

// ---------------------------------------------------------------- History

type Filter = 'all' | 'problems' | 'scheduled' | 'nightly' | 'weekly' | 'monthly' | 'yearly' | 'manual' | 'archive'

function HistoryCard({ history, hours, isSuper, locations }: { history: BackupRun[]; hours: number; isSuper: boolean; locations: BackupLocation[] }) {
  const [filter, setFilter] = useState<Filter>('all')
  const [loc, setLoc] = useState('all')
  const [open, setOpen] = useState<BackupRun | null>(null)
  const shown = history
    .filter((r) =>
      filter === 'all'
        ? true
        : filter === 'problems'
          ? !r.ok
          : filter === 'archive'
            ? !!r.results?.some((x) => x.archive || x.archiveWarning) // runs that backed up the archive (details in the row's panel)
            : (r.covers?.length ? r.covers : [r.reason]).includes(filter),
    )
    .filter((r) => loc === 'all' || r.results?.some((x) => x.locationId === loc))
  const chips: [Filter, string][] = [
    ['all', 'All'],
    ['problems', 'Failed'],
    ['scheduled', 'Periodic'],
    ['nightly', 'Daily'],
    ['weekly', 'Weekly'],
    ['monthly', 'Monthly'],
    ['yearly', 'Yearly'],
    ['manual', 'Manual'],
    ['archive', 'Archive'],
  ]
  return (
    <section className={card}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="mr-2 font-semibold">Backup history</h2>
        {chips.map(([f, label]) => (
          <button
            key={f}
            title={f === 'scheduled' ? `Periodic backups (now every ${hours} hours), also those made with an older interval` : undefined}
            className={`rounded-full px-3 py-1 text-sm ${filter === f ? 'bg-brand-100 font-medium text-brand-900' : 'text-gray-600 hover:bg-gray-100'}`} onClick={() => setFilter(f)}>
            {label}
          </button>
        ))}
        {isSuper && locations.length > 1 && (
          <select className="ml-auto rounded-full bg-gray-50 px-3 py-1 text-sm ring-1 ring-gray-200" value={loc} onChange={(e) => setLoc(e.target.value)}>
            <option value="all">All locations</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        )}
      </div>
      {shown.length === 0 ? (
        <p className="text-gray-500">{history.length ? 'Nothing matches this filter.' : 'No backups yet.'}</p>
      ) : (
        <div className="divide-y divide-gray-100">
          {shown.slice(0, 50).map((r) => (
            <button key={r.id} className="flex w-full items-start gap-3 py-2.5 text-left hover:bg-gray-50 sm:items-center" onClick={() => setOpen(r)}>
              {warned(r) ? (
                <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-600 sm:mt-0" />
              ) : r.ok ? (
                <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-green-600 sm:mt-0" />
              ) : (
                <XCircle size={18} className="mt-0.5 shrink-0 text-red-600 sm:mt-0" />
              )}
              {/* Phone: date | time taken, type | kept, then the locations. Wider screens: one line */}
              <div className="grid min-w-0 flex-1 grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 sm:flex sm:gap-x-4">
                <span className="text-sm font-medium sm:order-1 sm:w-40 sm:shrink-0 sm:font-normal">{when(r.startedAt)}</span>
                <span className="text-right text-xs text-gray-500 sm:order-5">{duration(r)}</span>
                <span className="text-sm text-gray-600 sm:order-2 sm:w-32 sm:shrink-0">{typeLabel(r)}</span>
                <span className="flex justify-end gap-1 sm:order-4">
                  {keptRoles(r).length > 0 ? (
                    keptRoles(r).map((k) => (
                      <span key={k} className="rounded-full bg-brand-50 px-2 py-0.5 text-xs text-brand-900" title="Kept by the saved backups limit">
                        {ROLE[k]}
                      </span>
                    ))
                  ) : r.results?.length && r.results.every((x) => !x.ok || x.removed) && r.ok ? (
                    <span className="text-xs text-gray-400" title="Deleted by the saved backups limit">
                      Removed
                    </span>
                  ) : null}
                </span>
                <span className="col-span-2 flex min-w-0 flex-wrap gap-1.5 sm:order-3 sm:flex-1">
                  {(r.results ?? []).map((x) => {
                    // Per location: saved there, or removed there later by its saved backups limit (folders only:
                    // the office box cleans up itself and doesn't say which backups it removed)
                    const removed = x.ok && !!x.removed
                    const title = x.archiveWarning
                      ? x.archiveWarning
                      : removed
                        ? `Removed from ${x.name} by its saved backups limit`
                        : x.ok
                          ? `Saved on ${x.name}`
                          : x.error
                    return (
                      <span
                        key={x.locationId}
                        title={title}
                        className={`rounded-full px-2 py-0.5 text-xs ${!x.ok ? 'bg-red-50 text-red-700' : x.archiveWarning ? 'bg-amber-50 text-amber-800' : removed ? 'bg-gray-100 text-gray-400 line-through' : 'bg-green-50 text-green-800'}`}
                      >
                        {!x.ok ? '✗' : x.archiveWarning ? '⚠' : removed ? '' : '✓'} {x.name}
                      </span>
                    )
                  })}
                  {!r.results?.length && !r.ok && <span className="text-xs text-red-700">Failed before copying</span>}
                </span>
              </div>
            </button>
          ))}
        </div>
      )}
      <RunDialog run={open} isSuper={isSuper} onClose={() => setOpen(null)} />
    </section>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 text-sm">
      <span className="w-28 shrink-0 text-gray-500">{label}</span>
      <span className="min-w-0 flex-1">{children}</span>
    </div>
  )
}

function RunDialog({ run, isSuper, onClose }: { run: BackupRun | null; isSuper: boolean; onClose: () => void }) {
  return (
    <Dialog open={!!run} title="Backup details" onClose={onClose}>
      {run && (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Row label="Result">{run.ok ? <span className="text-green-700">Success</span> : <span className="text-red-700">Failed</span>}</Row>
            <Row label="Type">{typeLabel(run)}</Row>
            <Row label="Started by">{run.requestedBy === 'schedule' ? 'Schedule' : run.requestedBy}</Row>
            <Row label="Started">{when(run.startedAt)}</Row>
            <Row label="Duration">{duration(run)}</Row>
            {isSuper && run.error && <Row label="Error">{run.error}</Row>}
          </div>
          <div className="space-y-2">
            {(run.results ?? []).map((x) => (
              <div key={x.locationId} className={`rounded-xl p-3 text-sm ring-1 ${x.ok ? 'ring-green-100' : 'bg-red-50 ring-red-100'}`}>
                <div className="font-medium">
                  {x.ok ? '✓' : '✗'} {x.name}
                </div>
                {x.keptAs?.length ? (
                  <div className="mt-1 text-xs text-brand-900">Kept as: {ORDER.filter((k) => x.keptAs?.includes(k)).map((k) => ROLE[k]).join(', ')}</div>
                ) : x.removed ? (
                  <div className="mt-1 text-xs text-gray-500">Removed by the saved backups limit</div>
                ) : null}
                {x.archive && (
                  <div className="mt-1 text-xs text-gray-600">
                    Archive included{isSuper ? ` · snapshot ${x.archive.snapshot} · added ${size(x.archive.bytesAdded)}` : ''}
                  </div>
                )}
                {x.archiveWarning && <div className="mt-1 rounded-lg bg-amber-50 px-2 py-1 text-xs text-amber-900">⚠ {x.archiveWarning}</div>}
                {isSuper && (
                  <div className="mt-1 space-y-0.5 text-xs text-gray-600">
                    <div className="font-mono">{x.path}</div>
                    {x.ok ? (
                      <div>
                        {x.snapshot ? (
                          <>
                            Snapshot <span className="font-mono">{x.snapshot}</span> · added {size(x.bytesAdded)}
                          </>
                        ) : (
                          'Archive only'
                        )}
                        {x.repoSize !== undefined ? ` · location size ${size(x.repoSize)}, ${x.snapshotCount ?? '?'} backups saved` : ''}
                      </div>
                    ) : (
                      <div className="text-red-700">{x.error}</div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
          {isSuper && run.log?.length ? (
            <details className="rounded-xl ring-1 ring-gray-200">
              <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Log of this backup</summary>
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all border-t border-gray-100 p-3 text-xs text-gray-700">{run.log.join('\n')}</pre>
            </details>
          ) : null}
          {isSuper && run.ok && <p className="text-xs text-gray-500">To restore from this backup, see Runbook › Restore and use the snapshot id above.</p>}
        </div>
      )}
    </Dialog>
  )
}
