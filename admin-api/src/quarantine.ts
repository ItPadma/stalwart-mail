import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { scan, type ScanResult } from './clamav.js'
import { cfg } from './config.js'
import { attachmentNames, extensionOf, summary } from './mime.js'
import { badExtensions } from './stalwart.js'

// Quarantine: held emails are stored here (data volume), never in anyone's mailbox.
//   <id>.eml  = the original message, untouched
//   <id>.json = what the admin page shows
// Kept 30 days, then deleted automatically.

export type Reason = { type: 'virus' | 'fileType' | 'encrypted' | 'unscannable'; detail: string }
export type Held = {
  id: string
  at: string
  direction: 'incoming' | 'outgoing'
  from: string // header From (for display)
  mailFrom: string // envelope sender (for release)
  to: string[] // envelope recipients
  sender?: string // signed-in staff member (outgoing only)
  subject: string
  size: number
  attachments: string[]
  reasons: Reason[]
  releasable: boolean // false when a real virus was found: delete-only
}

// ---------- Checking a message or a file ----------

export type Verdict = { held: boolean; virus: string | null; reasons: Reason[]; attachments: string[] }

export async function inspect(raw: Buffer, fileName?: string): Promise<Verdict> {
  const text = raw.toString('utf8')
  const attachments = fileName ? [fileName] : attachmentNames(text)
  const bad = await badExtensions().catch(() => new Set<string>()) // scanner still runs if the list can't be read
  const reasons: Reason[] = []
  for (const a of attachments) {
    const ext = extensionOf(a)
    if (ext && bad.has(ext)) reasons.push({ type: 'fileType', detail: `${a} (.${ext} files are held for admin approval)` })
  }
  const r: ScanResult = await scan(raw)
  let virus: string | null = null
  if (r.status === 'virus') {
    virus = r.name
    reasons.unshift({ type: 'virus', detail: r.name })
  } else if (r.status === 'encrypted') reasons.push({ type: 'encrypted', detail: 'Password-protected file: it cannot be checked for viruses' })
  else if (r.status === 'unscannable') reasons.push({ type: 'unscannable', detail: `Could not be fully scanned (${r.name})` })
  return { held: reasons.length > 0, virus, reasons, attachments }
}

// ---------- Storage ----------

const dir = () => cfg.quarantineDir
const safeId = (id: string) => (/^[0-9a-f-]{36}$/.test(id) ? id : null)

export async function store(raw: Buffer, info: Omit<Held, 'id' | 'at' | 'from' | 'subject' | 'size' | 'releasable'>): Promise<Held> {
  await mkdir(dir(), { recursive: true })
  const s = summary(raw.toString('utf8'))
  const held: Held = {
    ...info,
    id: randomUUID(),
    at: new Date().toISOString(),
    from: s.from,
    subject: s.subject,
    size: raw.length,
    releasable: !info.reasons.some((r) => r.type === 'virus'),
  }
  await writeFile(join(dir(), `${held.id}.eml`), raw)
  await writeFile(join(dir(), `${held.id}.json`), JSON.stringify(held, null, 2))
  return held
}

export async function list(): Promise<Held[]> {
  await mkdir(dir(), { recursive: true })
  const files = (await readdir(dir())).filter((f) => f.endsWith('.json'))
  const out: Held[] = []
  for (const f of files) {
    try {
      out.push(JSON.parse(await readFile(join(dir(), f), 'utf8')))
    } catch {
      /* half-written file: skip */
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at))
}

export async function get(id: string): Promise<{ held: Held; raw: Buffer } | null> {
  const ok = safeId(id)
  if (!ok) return null
  try {
    const held = JSON.parse(await readFile(join(dir(), `${ok}.json`), 'utf8')) as Held
    return { held, raw: await readFile(join(dir(), `${ok}.eml`)) }
  } catch {
    return null
  }
}

export async function remove(id: string) {
  const ok = safeId(id)
  if (!ok) return
  await rm(join(dir(), `${ok}.eml`), { force: true })
  await rm(join(dir(), `${ok}.json`), { force: true })
}

// Delete everything older than QUARANTINE_DAYS (runs every hour)
export async function cleanup() {
  const limit = Date.now() - cfg.quarantineDays * 24 * 3600 * 1000
  try {
    for (const f of await readdir(dir())) {
      const s = await stat(join(dir(), f))
      if (s.mtimeMs < limit) await rm(join(dir(), f), { force: true })
    }
  } catch {
    /* folder not there yet */
  }
}

// ---------- Release mark ----------
// A released outgoing email is sent again; this signed, single-use, short-lived header tells the scan hook "already approved".
export const RELEASE_HEADER = 'X-Office-Release'
const RELEASE_TTL_MS = 5 * 60_000
const pendingReleases = new Map<string, number>() // quarantine id -> expiry timestamp
const sign = (id: string) => createHmac('sha256', cfg.mtaHookSecret || 'unset').update(id).digest('hex')

export function markReleased(raw: Buffer, id: string): Buffer {
  const now = Date.now()
  for (const [k, exp] of pendingReleases) if (exp < now) pendingReleases.delete(k)
  pendingReleases.set(id, now + RELEASE_TTL_MS)
  return Buffer.concat([Buffer.from(`${RELEASE_HEADER}: ${id}.${sign(id)}\r\n`, 'binary'), raw])
}

export function isReleased(headerValue: string | undefined): boolean {
  const m = headerValue?.trim().match(/^([0-9a-f-]{36})\.([0-9a-f]{64})$/)
  if (!m) return false
  const id = m[1]
  const exp = pendingReleases.get(id)
  if (!exp || exp < Date.now()) {
    pendingReleases.delete(id)
    return false
  }
  const a = Buffer.from(m[2])
  const b = Buffer.from(sign(id))
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false
  pendingReleases.delete(id) // single-use: cannot be replayed on future emails
  return true
}
