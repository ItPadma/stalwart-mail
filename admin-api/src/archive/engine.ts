import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { audit } from '../audit.js'
import type { Admin } from '../auth.js'
import { cfg } from '../config.js'
import { alertArchive } from '../monitor.js'
import { readSettings as readBackupSettings, readStatus as readBackupStatus } from '../routes/backups.js'
import { destroyEmails, listAccounts, listGroups, mailboxList, oldEmails, rawBuffer, type ArchiveCandidate, type MailboxInfo } from '../stalwart.js'
import { q } from './db.js'
import { checkLocation, checkPath, filesOf, holdsArchive, isIntact, relPath, removeEverywhere, sameContent, sha256, writeEmail, type Loc } from './store.js'

// The nightly archive. Mail older than the chosen age leaves the mailboxes:
//   1. the .eml is written to the active location and read back (checked),
//   2. a row goes into the search index,
//   3. only then the email is deleted from the mailbox. Any failure: it stays in the mailbox, tried again next night.
// Trash and Spam are skipped (emptied after 30 days anyway); mail restored from the archive ($restored) stays.
// It runs from "Archive runs at" until 04:30 and continues the next night. It never runs at the same time as a
// backup: it waits for a running backup, and pauses when a backup is due (the backup runner leaves a note).

// ---------------------------------------------------------------- settings + state (/data)
export const TIMES = Array.from({ length: 20 }, (_, i) => `${String((19 + Math.floor(i / 2)) % 24).padStart(2, '0')}:${i % 2 ? '30' : '00'}`) // 19:00 … 04:30
export const AGES = [1, 2, 3, 5] as const
export const RETENTIONS = [0, 5, 7, 10] as const // 0 = never delete

// active = the automatic nightly archive (Run now works either way). location = id of the active location.
export type ArchiveSettings = { active: boolean; location: string; runAt: string; ageYears: number; retentionYears: number; locations: Loc[] }
export type Run = {
  id: string
  by: string
  startedAt: string
  endedAt?: string
  status: 'running' | 'waiting' | 'done' | 'stopped' | 'failed'
  note?: string
  archived: number
  failed: number
  bytes: number
  deleted: number
  lastError?: string
}
export type CopyJob = {
  id: string
  from: string // location names (shown on the page)
  to: string
  fromPath: string
  toPath: string
  by: string
  phase: 'checking' | 'question' | 'copying' | 'waiting' | 'done' | 'failed' | 'cancelled'
  startedAt: string
  endedAt?: string
  total: number
  checked: number
  identical: number
  conflicts: number
  toCopy: number
  copied: number
  replaced: number
  kept: number
  skipped: number
  failed: number
  choice?: 'replace' | 'keep' | 'skip'
  error?: string
}
// copy = the copy in progress (if any); copyHistory = the last 10 finished copies, newest first
type State = { lastNight: string | null; current: Run | null; history: Run[]; copy: CopyJob | null; copyHistory: CopyJob[] }

const SETTINGS = () => join('/data', 'archive.json')
const STATE = () => join('/data', 'archive-state.json')
const RUNNING_FLAG = () => join(cfg.backupDir, 'archive-running.json') // the backup runner waits while this is fresh
const BACKUP_WAITING = () => join(cfg.backupDir, 'backup-waiting.json') // the runner wants to start: archive pauses

const DEFAULTS: ArchiveSettings = { active: true, location: 'local', runAt: '23:00', ageYears: 2, retentionYears: 0, locations: [{ id: 'local', name: 'Local', path: cfg.archiveDefaultPath }] }

async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  } catch {
    return fallback
  }
}
async function writeJson(path: string, data: unknown) {
  const tmp = `${path}.tmp`
  await writeFile(tmp, JSON.stringify(data, null, 2))
  await rename(tmp, path)
}

export async function readSettings(): Promise<ArchiveSettings> {
  const saved = await readJson<Partial<ArchiveSettings> & { paused?: boolean }>(SETTINGS(), {})
  const { paused, ...rest } = saved
  const s = { ...DEFAULTS, ...rest }
  if (saved.active === undefined && paused !== undefined) s.active = !paused // older settings file
  if (!s.locations?.length) s.locations = DEFAULTS.locations
  return s
}
export const locOf = (s: ArchiveSettings, id: string) => s.locations.find((l) => l.id === id)
// Also tells the backup runner (host) which folders hold the archive ("Archive" ticked on a backup location)
export async function saveSettings(s: ArchiveSettings) {
  await writeJson(SETTINGS(), s)
  await publishArchivePaths(s)
}
export async function publishArchivePaths(s?: ArchiveSettings) {
  const settings = s ?? (await readSettings())
  await writeJson(join(cfg.backupDir, 'archive-paths.json'), { root: cfg.archiveRoot, paths: settings.locations.map((l) => l.path), at: new Date().toISOString() }).catch((e) =>
    console.error('archive paths for the backup runner:', e),
  )
}
let state: State | null = null
export async function readState(): Promise<State> {
  state ??= await readJson<State>(STATE(), { lastNight: null, current: null, history: [], copy: null, copyHistory: [] })
  state.copyHistory ??= []
  if (state.copy && !['checking', 'question', 'copying', 'waiting'].includes(state.copy.phase)) {
    state.copyHistory = [state.copy, ...state.copyHistory].slice(0, 10) // older file: the last copy goes into the history
    state.copy = null
  }
  return state
}
let saving = Promise.resolve()
const saveState = () => (saving = saving.then(() => writeJson(STATE(), state)).catch((e) => console.error('archive state:', e)))

export const SYSTEM: Admin = { id: 'system', email: 'system (archive)', name: 'system', roles: [] }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300)

// ---------------------------------------------------------------- office clock + night window (19:00 … 04:30)
const clockFmt = new Intl.DateTimeFormat('en-CA', { timeZone: cfg.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
function clock(d = new Date()) {
  const p = Object.fromEntries(clockFmt.formatToParts(d).map((x) => [x.type, x.value]))
  return { date: `${p.year}-${p.month}-${p.day}`, h: Number(p.hour), m: Number(p.minute) }
}
const nightMin = (h: number, m: number) => (h < 12 ? h + 24 : h) * 60 + m // 19:00 = 1140 … 04:30 = 1710
const atMin = (t: string) => nightMin(Number(t.slice(0, 2)), Number(t.slice(3)))
const END = nightMin(4, 30)
const nightKey = () => clock(new Date(Date.now() - 12 * 3600_000)).date // the evening the night started
const inNight = () => {
  const c = clock()
  return (c.h >= 19 || c.h < 5) && nightMin(c.h, c.m) <= END
}

// The backup times of the night (Daily, Weekly, Monthly, Yearly, Periodic slots), "HH:MM"
async function backupTimes(): Promise<string[]> {
  const b = await readBackupSettings()
  if (!b) return []
  const s = b.schedule
  const slots = Array.from({ length: Math.floor(24 / s.intervalHours) }, (_, i) => `${String(i * s.intervalHours).padStart(2, '0')}:00`)
  return [s.nightlyAt, s.weeklyAt, s.monthlyAt, s.yearlyAt, ...slots]
}

// ---------------------------------------------------------------- backups first
async function fresh(path: string, maxMs: number) {
  try {
    return Date.now() - (await stat(path)).mtimeMs < maxMs
  } catch {
    return false
  }
}
export async function backupBusy() {
  const st = await readBackupStatus()
  const running = !!st.running && Date.now() - Date.parse(st.running.startedAt) < 12 * 3600_000
  return running || (await fresh(BACKUP_WAITING(), 15 * 60_000))
}
let heartbeat: NodeJS.Timeout | null = null
async function setActive(on: boolean) {
  if (heartbeat) clearInterval(heartbeat)
  heartbeat = null
  if (on) {
    const beat = () => writeFile(RUNNING_FLAG(), JSON.stringify({ since: new Date().toISOString(), pid: process.pid })).catch(() => {})
    await beat()
    heartbeat = setInterval(beat, 30_000)
  } else await unlink(RUNNING_FLAG()).catch(() => {})
}

// ---------------------------------------------------------------- the run
let active: { run: Run; manual: boolean; stop: boolean } | null = null
export const isRunning = () => !!active

function cutoff(s: ArchiveSettings) {
  const days = cfg.archiveAfterDays ?? s.ageYears * 365.25
  return new Date(Date.now() - days * 86400_000)
}
const people = (list: ArchiveCandidate['from']) => (list ?? []).map((a) => (a.name ? `${a.name} <${a.email ?? ''}>` : (a.email ?? ''))).join(', ')

export const isStopping = () => !!active?.stop
export async function requestStop() {
  if (!active) throw new Error('The archive is not running.')
  active.stop = true
  active.run.note = 'Stopping… the email being moved now is finished first, so nothing is half-done.'
  await saveState()
}

export async function startRun(by: Admin | null) {
  if (active) throw new Error('The archive is already running.')
  const manual = !!by
  const run: Run = { id: randomUUID().slice(0, 8), by: by?.email ?? 'schedule', startedAt: new Date().toISOString(), status: 'running', archived: 0, failed: 0, bytes: 0, deleted: 0 }
  active = { run, manual, stop: false }
  const st = await readState()
  st.current = run
  await saveState()
  void execute(run, manual).catch((e) => console.error('archive run:', e))
  return run
}

const shouldStop = () => !active || active.stop || (!active.manual && !inNight())

// Wait while a backup runs. false = the night ended (or stop pressed) while waiting.
async function waitForBackups(run: Run) {
  if (!(await backupBusy())) return true
  await setActive(false)
  run.status = 'waiting'
  run.note = 'Paused: a backup is running. The archive continues when it is finished.'
  await saveState()
  while (await backupBusy()) {
    if (shouldStop()) return false
    await sleep(30_000)
  }
  run.status = 'running'
  run.note = undefined
  await setActive(true)
  await saveState()
  return true
}

async function execute(run: Run, manual: boolean) {
  const s = await readSettings()
  let result: Run['status'] = 'done'
  try {
    // Same time as a backup: the backup goes first
    if (!manual && (await backupTimes()).includes(s.runAt)) {
      run.status = 'waiting'
      run.note = 'A backup is set for the same time: it runs first.'
      await saveState()
      await sleep(6 * 60_000)
    }
    await setActive(true)
    run.status = 'running'
    run.note = undefined
    if (!(await waitForBackups(run))) throw Object.assign(new Error('Stopped before it started.'), { stopped: true })

    const target = locOf(s, s.location)
    if (!target) throw new Error('No archive location is chosen. Nothing was archived.')
    const loc = await checkLocation(target)
    if (loc.status !== 'ok') throw new Error(`Location "${target.name}" can't be used: ${loc.detail}. Nothing was archived; the mail stays in the mailboxes.`)

    run.deleted = await applyRetention(s)
    const before = cutoff(s).toISOString().replace(/\.\d{3}Z$/, 'Z') // JMAP dates without milliseconds
    const accounts = [...(await listAccounts()).map((a) => ({ id: a.id, name: a.name })), ...(await listGroups()).map((g) => ({ id: g.id, name: g.name }))]

    for (const acc of accounts) {
      const r = await archiveAccount(acc, target, before, run)
      if (r === 'stopped') {
        result = 'stopped'
        break
      }
    }
    if (result === 'stopped') run.note = active?.stop ? 'Stopped by an admin. It continues at the next run.' : 'The night window ended (04:30). It continues tomorrow night.'
    else if (run.failed) result = 'failed'
  } catch (e) {
    if ((e as { stopped?: boolean }).stopped) {
      result = 'stopped'
      run.note = active?.stop ? 'Stopped by an admin.' : 'The night window ended while waiting for a backup.'
    } else {
      result = 'failed'
      run.lastError = errText(e)
    }
  } finally {
    await setActive(false)
  }
  run.status = result
  run.endedAt = new Date().toISOString()
  const st = await readState()
  st.current = null
  st.history = [run, ...st.history].slice(0, 30)
  if (!manual) st.lastNight = nightKey()
  await saveState()
  active = null

  const summary = `${run.archived} emails archived (${(run.bytes / 1024 ** 2).toFixed(1)} MB), ${run.failed} failed, ${run.deleted} removed by the keep rule`
  await audit(SYSTEM, 'archive.run', locOf(s, s.location)?.name ?? s.location, result === 'failed' ? 'failed' : 'ok', `${result}: ${summary}${run.lastError ? `; ${run.lastError}` : ''}`)
  if (result === 'failed') await alertArchive(`Archive run ${result}: ${summary}.${run.lastError ? `\n${run.lastError}` : ''}`)
}

async function archiveAccount(acc: { id: string; name: string }, location: Loc, before: string, run: Run): Promise<'done' | 'stopped'> {
  let boxes: MailboxInfo[]
  try {
    boxes = await mailboxList(acc.id)
  } catch (e) {
    run.lastError = `${acc.name}: ${errText(e)}`
    return 'done' // e.g. an account without mail: skip it
  }
  const skip = boxes.filter((b) => b.role === 'trash' || b.role === 'junk').map((b) => b.id)
  const byId = new Map(boxes.map((m) => [m.id, m]))
  const ROLE: Record<string, string> = { inbox: 'Inbox', sent: 'Sent', drafts: 'Drafts', archive: 'Archive' }
  const pathOf = (m: MailboxInfo): string => {
    const own = (m.role && ROLE[m.role]) || m.name
    const parent = m.parentId ? byId.get(m.parentId) : undefined
    return parent ? `${pathOf(parent)}/${own}` : own
  }

  let position = 0 // emails that failed stay at the front of the list: skip them
  for (;;) {
    if (shouldStop()) return 'stopped'
    if (!(await waitForBackups(run))) return 'stopped'
    const loc = await checkLocation(location)
    if (loc.status !== 'ok') throw new Error(`Location "${location.name}" stopped working: ${loc.detail}`)
    if (loc.freeBytes !== null && loc.freeBytes < 1024 ** 3) throw new Error(`Location "${location.name}" has less than 1 GB free. The archive stopped; the rest stays in the mailboxes.`)

    const batch = await oldEmails(acc.id, before, skip, position, 25)
    if (!batch.length) return 'done'
    const done: string[] = []
    for (const m of batch) {
      if (active?.stop) break // Stop: finish here; what is already written is still removed from the mailbox below
      try {
        const raw = await rawBuffer(acc.id, m.blobId)
        const hash = sha256(raw)
        await writeEmail(location, relPath(acc.id, m.receivedAt, hash), raw, hash)
        const box = Object.keys(m.mailboxIds).find((id) => !skip.includes(id)) ?? Object.keys(m.mailboxIds)[0]
        const folder = box && byId.get(box) ? pathOf(byId.get(box)!) : 'Other'
        await q(
          `INSERT INTO archive_email (account_id, account_name, jmap_id, folder, sha256, size_bytes, received_at, from_addr, to_addr, subject, has_attachment, location)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (account_id, jmap_id) DO NOTHING`,
          [acc.id, acc.name, m.id, folder, hash, raw.length, m.receivedAt, people(m.from), [people(m.to), people(m.cc)].filter(Boolean).join(', '), m.subject ?? '', m.hasAttachment, location.id],
        )
        done.push(m.id)
        run.archived++
        run.bytes += raw.length
      } catch (e) {
        run.failed++
        position++
        run.lastError = `${acc.name}: ${errText(e)}`
      }
    }
    await destroyEmails(acc.id, done) // only what is safely in the archive
    await saveState()
  }
}

// "Delete archived mail older than": rows + files (a file shared by two rows stays until the last one goes)
async function applyRetention(s: ArchiveSettings) {
  if (!s.retentionYears) return 0
  const limit = new Date(Date.now() - s.retentionYears * 365.25 * 86400_000).toISOString()
  let removed = 0
  for (;;) {
    const { rows } = await q<{ id: string; account_id: string; sha256: string; received_at: Date }>(
      'SELECT id, account_id, sha256, received_at FROM archive_email WHERE received_at < $1 ORDER BY id LIMIT 500',
      [limit],
    )
    if (!rows.length) return removed
    await q('DELETE FROM archive_email WHERE id = ANY($1::bigint[])', [rows.map((r) => r.id)])
    for (const r of rows) {
      const { rows: still } = await q('SELECT 1 FROM archive_email WHERE account_id = $1 AND sha256 = $2 LIMIT 1', [r.account_id, r.sha256])
      if (!still.length) await removeEverywhere(s.locations, relPath(r.account_id, r.received_at, r.sha256))
    }
    removed += rows.length
  }
}

// ---------------------------------------------------------------- scheduler
export async function startArchiveScheduler() {
  const st = await readState()
  // A run or copy cut off by a restart is not running any more
  if (st.current) {
    st.history = [{ ...st.current, status: 'stopped' as const, note: 'Interrupted (the server restarted). It continues at the next run.', endedAt: new Date().toISOString() }, ...st.history].slice(0, 30)
    st.current = null
  }
  if (st.copy && ['checking', 'question', 'copying', 'waiting'].includes(st.copy.phase)) {
    const cut: CopyJob = { ...st.copy, phase: 'failed', error: 'Interrupted (the server restarted). Start the copy again: files already copied are skipped.', endedAt: new Date().toISOString() }
    st.copyHistory = [cut, ...st.copyHistory].slice(0, 10)
    st.copy = null
  }
  await saveState()
  await setActive(false)
  await publishArchivePaths()

  const tick = async () => {
    if (active) return
    const s = await readSettings()
    if (!s.active || !inNight()) return
    const c = clock()
    if (nightMin(c.h, c.m) < atMin(s.runAt)) return
    if ((await readState()).lastNight === nightKey()) return
    await startRun(null)
  }
  setInterval(() => void tick().catch((e) => console.error('archive schedule:', e)), 60_000)
}

// ---------------------------------------------------------------- copy between locations (File Explorer style)
let copyWork: { stop: boolean; fresh: string[]; conflicts: string[]; answer?: (c: 'replace' | 'keep' | 'skip' | 'cancel') => void } | null = null

export async function startCopy(from: string, to: string, by: Admin) {
  const st = await readState()
  if (copyWork) throw new Error('A copy is already in progress.')
  if (from === to) throw new Error('Choose a different location to copy to.')
  const s = await readSettings()
  const src = locOf(s, from)
  const dst = locOf(s, to)
  if (!src || !dst) throw new Error('Unknown location.')
  const [a, b] = await Promise.all([checkLocation(src), checkLocation(dst)])
  if (a.status === 'missing') throw new Error(`"${src.name}" can't be read: ${a.detail}`)
  if (b.status !== 'ok') throw new Error(`"${dst.name}" can't be used: ${b.detail}`)
  const job: CopyJob = {
    id: randomUUID().slice(0, 8), from: src.name, to: dst.name, fromPath: src.path, toPath: dst.path, by: by.email, phase: 'checking', startedAt: new Date().toISOString(),
    total: 0, checked: 0, identical: 0, conflicts: 0, toCopy: 0, copied: 0, replaced: 0, kept: 0, skipped: 0, failed: 0,
  }
  st.copy = job
  copyWork = { stop: false, fresh: [], conflicts: [] }
  await saveState()
  await audit(by, 'archive.copy', `${src.name} → ${dst.name}`, 'ok', 'started')
  void runCopy(job, by).catch((e) => console.error('archive copy:', e))
  return job
}

export function answerCopy(choice: 'replace' | 'keep' | 'skip' | 'cancel') {
  if (!copyWork?.answer) throw new Error('No copy is waiting for an answer.')
  copyWork.answer(choice)
}
export function cancelCopy() {
  if (!copyWork) throw new Error('No copy is running.')
  copyWork.stop = true
  copyWork.answer?.('cancel')
}

async function copyOne(src: string, dst: string) {
  const name = src.split('/').pop()!
  const tmp = `${dst}.tmp-${process.pid}`
  await mkdir(join(dst, '..'), { recursive: true })
  await copyFile(src, tmp)
  const hash = name.replace(/ \(\d+\)/, '').replace('.eml.gz', '')
  const ok = /^[0-9a-f]{64}$/.test(hash) ? await isIntact(tmp, hash) : await sameContent(src, tmp)
  if (!ok) {
    await rm(tmp, { force: true })
    throw new Error(`copy check failed for ${name}`)
  }
  await rename(tmp, dst)
}

async function runCopy(job: CopyJob, by: Admin) {
  const work = copyWork!
  const save = () => saveState()
  try {
    const files = await filesOf({ id: '', name: job.from, path: job.fromPath })
    job.total = files.length
    for (const rel of files) {
      if (work.stop) throw Object.assign(new Error('cancelled'), { cancelled: true })
      const dst = join(job.toPath, rel)
      let exists = true
      try {
        await stat(dst)
      } catch {
        exists = false
      }
      if (!exists) work.fresh.push(rel)
      else if (await sameContent(join(job.fromPath, rel), dst)) job.identical++
      else work.conflicts.push(rel)
      job.checked++
      if (job.checked % 200 === 0) await save()
    }
    job.conflicts = work.conflicts.length
    job.toCopy = work.fresh.length

    if (job.conflicts) {
      job.phase = 'question'
      await save()
      const choice = await new Promise<'replace' | 'keep' | 'skip' | 'cancel'>((resolve) => (work.answer = resolve))
      work.answer = undefined
      if (choice === 'cancel') throw Object.assign(new Error('cancelled'), { cancelled: true })
      job.choice = choice
    }
    job.phase = 'copying'
    await save()

    const plan: [string, 'new' | 'conflict'][] = [...work.fresh.map((r) => [r, 'new'] as [string, 'new']), ...work.conflicts.map((r) => [r, 'conflict'] as [string, 'conflict'])]
    for (const [i, [rel, kind]] of plan.entries()) {
      if (work.stop) throw Object.assign(new Error('cancelled'), { cancelled: true })
      if (i % 20 === 0) {
        // never at the same time as the archive run or a backup
        while (active || (await backupBusy())) {
          if (job.phase !== 'waiting') {
            job.phase = 'waiting'
            await save()
          }
          if (work.stop) throw Object.assign(new Error('cancelled'), { cancelled: true })
          await sleep(30_000)
        }
        if (job.phase === 'waiting') job.phase = 'copying'
      }
      const src = join(job.fromPath, rel)
      let dst = join(job.toPath, rel)
      try {
        if (kind === 'conflict') {
          if (job.choice === 'skip') {
            job.skipped++
            continue
          }
          if (job.choice === 'keep') {
            for (let n = 2; ; n++) {
              const candidate = dst.replace(/\.eml\.gz$/, ` (${n}).eml.gz`)
              try {
                await stat(candidate)
              } catch {
                dst = candidate
                break
              }
            }
          }
        }
        await copyOne(src, dst)
        if (kind === 'new') job.copied++
        else if (job.choice === 'replace') job.replaced++
        else job.kept++
      } catch (e) {
        job.failed++
        job.error = errText(e)
      }
      if (i % 50 === 0) await save()
    }
    job.phase = job.failed ? 'failed' : 'done'
  } catch (e) {
    if ((e as { cancelled?: boolean }).cancelled) job.phase = 'cancelled'
    else {
      job.phase = 'failed'
      job.error = errText(e)
    }
  }
  job.endedAt = new Date().toISOString()
  copyWork = null
  const st = await readState()
  st.copy = null
  st.copyHistory = [job, ...st.copyHistory].slice(0, 10)
  await save()
  const summary = `${job.copied} copied, ${job.replaced} replaced, ${job.kept} kept both, ${job.skipped} skipped, ${job.identical} already there, ${job.failed} failed`
  await audit(by, 'archive.copy', `${job.from} → ${job.to}`, job.phase === 'failed' ? 'failed' : 'ok', `${job.phase}: ${summary}${job.error ? `; ${job.error}` : ''}`)
  if (job.phase === 'failed') await alertArchive(`Copy ${job.from} → ${job.to} failed: ${summary}.${job.error ? `\n${job.error}` : ''}`)
}

// ---------------------------------------------------------------- locations (name + folder path, like backups)
const slug = (name: string, taken: string[]) => {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'location'
  let id = base
  for (let i = 2; taken.includes(id); i++) id = `${base}-${i}`
  return id
}
// mkdir with a message people understand (e.g. /mnt itself belongs to root)
async function makeFolder(path: string) {
  try {
    await mkdir(path, { recursive: true })
  } catch (e) {
    const code = (e as { code?: string }).code
    if (code === 'EACCES' || code === 'EPERM')
      throw new Error(`Can't create "${path}": no permission. Choose a folder on a connected disk (e.g. /mnt/c/…), or ask IT to create it with owner 1000.`)
    if (code === 'EROFS') throw new Error(`Can't create "${path}": the disk is read-only.`)
    throw new Error(`Can't create "${path}": ${e instanceof Error ? e.message : String(e)}`)
  }
}
const cleanName = (name: string) => {
  const n = name.trim().replace(/\s+/g, ' ')
  if (!n || n.length > 60) throw new Error('Give the location a name (up to 60 characters).')
  return n
}

// New location: the folder is created if it doesn't exist yet (the disk / share itself must already be connected)
export async function addLocation(nameIn: string, pathIn: string) {
  const s = await readSettings()
  const name = cleanName(nameIn)
  const path = await checkPath(pathIn)
  if (s.locations.some((l) => l.name.toLowerCase() === name.toLowerCase())) throw new Error(`There is already a location called "${name}".`)
  if (s.locations.some((l) => l.path === path || path.startsWith(`${l.path}/`) || l.path.startsWith(`${path}/`))) throw new Error('This folder is the same as (or inside) another location.')
  await makeFolder(path)
  const loc: Loc = { id: slug(name, s.locations.map((l) => l.id)), name, path }
  await saveSettings({ ...s, locations: [...s.locations, loc] })
  return checkLocation(loc)
}

// Rename any time; a new path only while the old folder holds no archived mail (copy it first)
export async function editLocation(id: string, nameIn: string, pathIn: string) {
  const s = await readSettings()
  const old = locOf(s, id)
  if (!old) throw new Error('Unknown location.')
  const name = cleanName(nameIn)
  if (s.locations.some((l) => l.id !== id && l.name.toLowerCase() === name.toLowerCase())) throw new Error(`There is already a location called "${name}".`)
  let path = old.path
  if (pathIn.trim().replace(/\/+$/, '') !== old.path) {
    path = await checkPath(pathIn)
    if (s.locations.some((l) => l.id !== id && (l.path === path || path.startsWith(`${l.path}/`) || l.path.startsWith(`${path}/`))))
      throw new Error('This folder is the same as (or inside) another location.')
    if (await holdsArchive(old.path)) throw new Error(`"${old.name}" still holds archived mail at ${old.path}. Copy it to the new folder first (add the new folder as a location, then Copy to…).`)
    if (copyWork) throw new Error('A copy is in progress. Try again when it is finished.')
    await makeFolder(path)
  }
  const loc: Loc = { id, name, path }
  await saveSettings({ ...s, locations: s.locations.map((l) => (l.id === id ? loc : l)) })
  return { before: old, after: loc }
}

// Off the list: never the active one, never while archived mail is still in its folder. No file is deleted.
export async function removeLocation(id: string) {
  const s = await readSettings()
  const loc = locOf(s, id)
  if (!loc) throw new Error('Unknown location.')
  if (id === s.location) throw new Error('This is the archive location in use. Choose another one in Settings first.')
  if (copyWork) throw new Error('A copy is in progress. Try again when it is finished.')
  if (await holdsArchive(loc.path)) throw new Error(`"${loc.name}" still holds archived mail. Copy it to another location first; only an empty location can be removed.`)
  await saveSettings({ ...s, locations: s.locations.filter((l) => l.id !== id) })
  return loc
}
