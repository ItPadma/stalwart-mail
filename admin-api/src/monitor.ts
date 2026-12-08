import { randomUUID } from 'node:crypto'
import { readFile, stat, statfs, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { join } from 'node:path'
import { cfg } from './config.js'
import { officeboxProblem } from './routes/officebox.js'
import * as quarantine from './quarantine.js'
import { queueOverview } from './stalwart.js'

// Monitoring: a light checker inside admin-api (no Prometheus: the server has no RAM to spare).
// Every minute it measures the server and the services, keeps a state per alert and sends
// Telegram messages to the recipients ticked for that alert:
//   problem -> right away (or after the problem lasted "forMinutes")
//   still a problem -> a reminder every hour
//   fixed -> one "resolved" message
// Recipients (people or groups) add themselves by sending /start to the bot; a super admin approves.

// ---------------------------------------------------------------- settings + state files
const CONFIG = () => join('/data', 'monitor.json')
const STATE = () => join('/data', 'monitor-state.json')

export type Recipient = { id: string; chatId: number; name: string; kind: 'person' | 'group'; addedAt: string }
export type Pending = { chatId: number; name: string; kind: 'person' | 'group'; at: string }
export type MonitorConfig = { recipients: Recipient[]; pending: Pending[]; alerts: Record<string, string[]> } // alert id -> recipient ids
type AlertState = { status: 'ok' | 'pending' | 'problem'; since: string | null; lastSent: string | null; detail: string }
type State = { alerts: Record<string, AlertState>; telegramOffset: number }

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return { ...fallback, ...JSON.parse(await readFile(file, 'utf8')) }
  } catch {
    return fallback
  }
}
export const readConfig = () => readJson<MonitorConfig>(CONFIG(), { recipients: [], pending: [], alerts: {} })
export const saveConfig = (c: MonitorConfig) => writeFile(CONFIG(), JSON.stringify(c, null, 2))
const readState = () => readJson<State>(STATE(), { alerts: {}, telegramOffset: 0 })
const saveState = (s: State) => writeFile(STATE(), JSON.stringify(s, null, 2))

// ---------------------------------------------------------------- the alerts
export const ALERTS = [
  { id: 'disk', name: 'Disk almost full', rule: 'Over 85% used', forMinutes: 2 },
  { id: 'services', name: 'A service stopped', rule: 'Not answering for 2 minutes', forMinutes: 2 },
  { id: 'queue', name: 'Mail queue stuck', rule: 'A message waiting over 30 minutes', forMinutes: 0 },
  { id: 'clamav', name: 'Antivirus not answering', rule: 'No answer for 2 minutes', forMinutes: 2 },
  { id: 'quarantine', name: 'Quarantine growing', rule: 'More than 20 emails waiting', forMinutes: 0 },
  { id: 'ram', name: 'Memory high', rule: 'Over 90% for 10 minutes', forMinutes: 10 },
  { id: 'cpu', name: 'Processor busy', rule: 'Over 90% for 10 minutes', forMinutes: 10 },
  { id: 'backup', name: 'Backup failed', rule: 'Every failed backup', forMinutes: 0 },
  { id: 'archive', name: 'Archive problem', rule: 'A failed archive run or copy', forMinutes: 0 },
  { id: 'officebox', name: 'Office box problem', rule: 'Not reachable, cleanup failed or no cleanup report', forMinutes: 0 },
] as const
export type AlertId = (typeof ALERTS)[number]['id']
const DISK_LIMIT = 85
const LOAD_LIMIT = 90
const QUEUE_MINUTES = 30
const QUARANTINE_LIMIT = 20
const REMIND_MS = 3600_000

// ---------------------------------------------------------------- measurements
export type Disk = { label: string; path: string; usedPct: number; used: number; total: number }
export type Service = { name: string; ok: boolean; detail: string }
export type Snapshot = {
  at: string
  disks: Disk[]
  ram: { usedPct: number; used: number; total: number } | null
  cpu: { usedPct: number } | null
  services: Service[]
  clamav: Service
  queue: { known: boolean; waiting: number; oldestMinutes: number | null; detail: string }
  quarantine: { waiting: number }
  officebox: string | null // problem text (Backups page: office box locations)
}
let last: Snapshot | null = null
export const lastSnapshot = () => last

// Disks to watch: MONITOR_DISKS="Mail data=/data,Backups=/backup"; the same disk is shown once
async function disks(): Promise<Disk[]> {
  const out: Disk[] = []
  const seen = new Set<number>()
  for (const part of cfg.monitorDisks.split(',')) {
    const [label, path] = part.includes('=') ? part.split('=') : [part, part]
    try {
      const dev = (await stat(path.trim())).dev
      if (seen.has(dev)) continue
      seen.add(dev)
      const s = await statfs(path.trim())
      const total = s.blocks * s.bsize
      const used = total - s.bavail * s.bsize
      out.push({ label: label.trim(), path: path.trim(), used, total, usedPct: total ? Math.round((used / total) * 100) : 0 })
    } catch {
      /* not mounted: skipped */
    }
  }
  return out
}

// The container sees the server's own /proc/meminfo and /proc/stat
async function ram() {
  try {
    const m = Object.fromEntries((await readFile('/proc/meminfo', 'utf8')).split('\n').map((l) => [l.split(':')[0], Number.parseInt(l.split(':')[1] ?? '0') * 1024]))
    const total = m.MemTotal
    const used = total - (m.MemAvailable ?? m.MemFree)
    return { total, used, usedPct: Math.round((used / total) * 100) }
  } catch {
    return null
  }
}
let cpuPrev: { idle: number; total: number } | null = null
async function cpu() {
  try {
    const f = (await readFile('/proc/stat', 'utf8')).split('\n')[0].trim().split(/\s+/).slice(1).map(Number)
    const idle = f[3] + (f[4] ?? 0)
    const total = f.reduce((a, b) => a + b, 0)
    const prev = cpuPrev
    cpuPrev = { idle, total }
    if (!prev || total === prev.total) return null
    return { usedPct: Math.round((1 - (idle - prev.idle) / (total - prev.total)) * 100) }
  } catch {
    return null
  }
}

const tcp = (host: string, port: number, timeoutMs = 5000) =>
  new Promise<string | null>((resolve) => {
    const s = connect({ host, port })
    const done = (err: string | null) => {
      s.destroy()
      resolve(err)
    }
    s.setTimeout(timeoutMs, () => done('no answer'))
    s.on('connect', () => done(null))
    s.on('error', (e) => done(e.message))
  })

async function http(url: string): Promise<string | null> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'manual' }) // any answer = running
    return null
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

// ClamAV answers PING with PONG
const clamPing = () =>
  new Promise<string | null>((resolve) => {
    const s = connect({ host: cfg.clamavHost, port: cfg.clamavPort })
    let reply = ''
    const done = (err: string | null) => {
      s.destroy()
      resolve(err)
    }
    s.setTimeout(5000, () => done('no answer'))
    s.on('connect', () => s.write('zPING\0'))
    s.on('data', (d) => {
      reply += d.toString()
      if (reply.includes('PONG')) done(null)
    })
    s.on('error', (e) => done(e.message))
    s.on('end', () => done(reply.includes('PONG') ? null : 'unexpected answer'))
  })

async function services(): Promise<Service[]> {
  const checks: [string, Promise<string | null>][] = [
    ['Stalwart (mail)', http(cfg.stalwartUrl)],
    ['Keycloak (sign-in)', http(`${cfg.keycloakUrl}/realms/${cfg.realm}`)],
    ['Postgres (database)', tcp(cfg.postgresHost, 5432)],
    ['Nginx (web)', tcp(cfg.nginxHost, 443)],
  ]
  return Promise.all(checks.map(async ([name, p]) => {
    const err = await p
    return { name, ok: !err, detail: err ?? 'running' }
  }))
}

async function measure(): Promise<Snapshot> {
  const [d, r, c, s, clam, q, held] = await Promise.all([
    disks(),
    ram(),
    cpu(),
    services(),
    clamPing(),
    queueOverview().catch((e) => ({ known: false as const, waiting: 0, oldestMinutes: null, detail: e instanceof Error ? e.message : String(e) })),
    quarantine.list().catch(() => []),
  ])
  const office = await officeboxProblem().catch((e) => `Office box check failed: ${e instanceof Error ? e.message : String(e)}`)
  return {
    at: new Date().toISOString(),
    disks: d,
    ram: r,
    cpu: c,
    services: s,
    clamav: { name: 'ClamAV (antivirus)', ok: !clam, detail: clam ?? 'running' },
    queue: q,
    quarantine: { waiting: held.length },
    officebox: office,
  }
}

// Is each alert's condition true right now? (null = can't tell: no change)
function problems(s: Snapshot): Record<Exclude<AlertId, 'backup' | 'archive'>, string | null | undefined> {
  const gb = (b: number) => `${(b / 1024 ** 3).toFixed(1)} GB`
  const full = s.disks.filter((d) => d.usedPct >= DISK_LIMIT)
  const down = s.services.filter((x) => !x.ok)
  return {
    disk: full.length ? full.map((d) => `${d.label}: ${d.usedPct}% used (${gb(d.used)} of ${gb(d.total)})`).join('\n') : null,
    services: down.length ? down.map((x) => `${x.name}: ${x.detail}`).join('\n') : null,
    queue: !s.queue.known ? undefined : (s.queue.oldestMinutes ?? 0) >= QUEUE_MINUTES ? `${s.queue.waiting} message(s) waiting, the oldest for ${s.queue.oldestMinutes} minutes` : null,
    clamav: s.clamav.ok ? null : `ClamAV: ${s.clamav.detail}`,
    quarantine: s.quarantine.waiting > QUARANTINE_LIMIT ? `${s.quarantine.waiting} emails waiting in Admin › Quarantine` : null,
    ram: !s.ram ? undefined : s.ram.usedPct >= LOAD_LIMIT ? `Memory ${s.ram.usedPct}% used (${gb(s.ram.used)} of ${gb(s.ram.total)})` : null,
    cpu: !s.cpu ? undefined : s.cpu.usedPct >= LOAD_LIMIT ? `Processor ${s.cpu.usedPct}% busy` : null,
    officebox: s.officebox,
  }
}

// ---------------------------------------------------------------- Telegram
const api = (method: string, body?: Record<string, unknown>) =>
  fetch(`https://api.telegram.org/bot${cfg.telegramToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(35_000),
  }).then(async (r) => {
    const j = (await r.json()) as { ok: boolean; result?: any; description?: string }
    if (!j.ok) throw new Error(`Telegram: ${j.description ?? r.status}`)
    return j.result
  })

let botName: string | null = null
export async function botInfo(): Promise<{ enabled: boolean; username: string | null; error?: string }> {
  if (!cfg.telegramToken) return { enabled: false, username: null, error: 'TELEGRAM_BOT_TOKEN is not set in infra/.env' }
  try {
    botName ??= (await api('getMe')).username as string
    return { enabled: true, username: botName }
  } catch (e) {
    return { enabled: true, username: null, error: e instanceof Error ? e.message : String(e) }
  }
}

export const sendTo = (chatId: number, text: string) => api('sendMessage', { chat_id: chatId, text, disable_web_page_preview: true })

const officeTime = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: cfg.timeZone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso))
const lasted = (fromIso: string) => {
  const m = Math.max(1, Math.round((Date.now() - new Date(fromIso).getTime()) / 60_000))
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`
}

async function deliver(alertId: AlertId, text: string) {
  if (!cfg.telegramToken) return
  const c = await readConfig()
  const ids = new Set(c.alerts[alertId] ?? [])
  for (const r of c.recipients.filter((x) => ids.has(x.id))) {
    // A network hiccup ("fetch failed") must not lose an alert: 3 more tries, 5 s / 30 s / 2 min apart.
    // A refusal from Telegram itself (e.g. bot blocked) is not retried.
    for (const wait of [0, 5_000, 30_000, 120_000]) {
      if (wait) await new Promise((res) => setTimeout(res, wait))
      try {
        await sendTo(r.chatId, text)
        break
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        console.error(`telegram to ${r.name}${wait ? ' (retry)' : ''}:`, msg)
        if (msg.startsWith('Telegram:')) break
      }
    }
  }
}

// Called by the backup notifier for every failed backup
export const alertBackupFailed = (text: string) => deliver('backup', `🔴 Backup failed\n${text}\n\n${cfg.mailDomain} mail server`)
// The backup worked, but the archive was not (fully) included: same recipients, amber
export const alertBackupWarning = (text: string) => deliver('backup', `🟠 Backup warning\n${text}\n\n${cfg.mailDomain} mail server`)

// Called by the archive for a failed run / copy, or a location that can't be used
export const alertArchive = (text: string) => deliver('archive', `🟠 Archive problem\n${text}\n\n${cfg.mailDomain} mail server`)

// New chats: someone sent /start (or the bot was added to a group). They wait for a super admin.
async function pollTelegram(state: State) {
  if (!cfg.telegramToken) return
  const updates = (await api('getUpdates', { offset: state.telegramOffset, timeout: 25, allowed_updates: ['message', 'my_chat_member'] })) as any[]
  if (!updates.length) return
  const c = await readConfig()
  for (const u of updates) {
    state.telegramOffset = u.update_id + 1
    const msg = u.message
    const chat = msg?.chat ?? u.my_chat_member?.chat
    if (!chat) continue
    const isStart = typeof msg?.text === 'string' && msg.text.trim().startsWith('/start')
    const addedToGroup = u.my_chat_member && ['member', 'administrator'].includes(u.my_chat_member.new_chat_member?.status)
    if (!isStart && !addedToGroup) continue
    const kind: Pending['kind'] = chat.type === 'private' ? 'person' : 'group'
    const name = kind === 'person' ? [chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.username || String(chat.id) : chat.title ?? String(chat.id)
    if (c.recipients.some((r) => r.chatId === chat.id)) {
      if (isStart) await sendTo(chat.id, 'You already receive alerts from the mail server.').catch(() => {})
      continue
    }
    if (!c.pending.some((p) => p.chatId === chat.id)) c.pending.push({ chatId: chat.id, name, kind, at: new Date().toISOString() })
    await sendTo(chat.id, 'Hello! A super admin needs to add you in Admin › Monitoring before you receive alerts.').catch(() => {})
  }
  await saveConfig(c)
}

// ---------------------------------------------------------------- the loop
async function tick() {
  const state = await readState()
  const s = await measure()
  last = s
  const now = new Date()
  for (const a of ALERTS) {
    if (a.id === 'backup' || a.id === 'archive') continue // event-based (backup notifier, archive engine)
    const p = problems(s)[a.id]
    if (p === undefined) continue // couldn't measure: keep the state
    const cur = state.alerts[a.id] ?? { status: 'ok', since: null, lastSent: null, detail: '' }
    if (p === null) {
      if (cur.status === 'problem') await deliver(a.id, `✅ Resolved: ${a.name}\nIt lasted ${lasted(cur.since ?? now.toISOString())}.\n\n${cfg.mailDomain} mail server`)
      state.alerts[a.id] = { status: 'ok', since: null, lastSent: null, detail: '' }
      continue
    }
    const since = cur.status === 'ok' ? now.toISOString() : (cur.since ?? now.toISOString())
    const longEnough = now.getTime() - new Date(since).getTime() >= a.forMinutes * 60_000
    if (!longEnough) {
      state.alerts[a.id] = { status: 'pending', since, lastSent: null, detail: p }
      continue
    }
    const first = cur.status !== 'problem'
    const remind = !first && cur.lastSent && now.getTime() - new Date(cur.lastSent).getTime() >= REMIND_MS
    let lastSent = cur.lastSent
    if (first || remind) {
      await deliver(a.id, `🔴 ${first ? '' : `Still a problem (${lasted(since)}): `}${a.name}\n${p}\nSince ${officeTime(since)}\n\n${cfg.mailDomain} mail server`)
      lastSent = now.toISOString()
    }
    state.alerts[a.id] = { status: 'problem', since, lastSent, detail: p }
  }
  await saveState(state)
}

export async function alertStates() {
  return (await readState()).alerts
}

let running = false
export function startMonitor() {
  void cpu() // first CPU sample
  setInterval(() => {
    if (running) return
    running = true
    tick()
      .catch((e) => console.error('monitor:', e))
      .finally(() => (running = false))
  }, 60_000)
  setTimeout(() => void tick().catch((e) => console.error('monitor:', e)), 5_000)
  // Telegram: long polling for /start messages, one request at a time
  const poll = async () => {
    try {
      const st = await readState()
      await pollTelegram(st)
      const fresh = await readState() // keep alert states written meanwhile
      await saveState({ ...fresh, telegramOffset: st.telegramOffset })
    } catch (e) {
      console.error('telegram poll:', e instanceof Error ? e.message : e)
      await new Promise((r) => setTimeout(r, 30_000))
    }
    setTimeout(() => void poll(), cfg.telegramToken ? 1_000 : 300_000)
  }
  void poll()
}

export const newRecipientId = () => randomUUID().slice(0, 8)
