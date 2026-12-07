import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, statfs, unlink, writeFile } from 'node:fs/promises'
import { join, normalize } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { cfg } from '../config.js'

// Archive locations: a name + a folder path typed on the Archive page (like backup locations).
// The path must be inside an allowed parent folder (ARCHIVE_ALLOWED_PATHS), mounted into admin-api at the same path.
// Files: <path>/<account id>/<yyyy>/<mm>/<sha256>.eml.gz  (the name is the email's fingerprint)

export type Loc = { id: string; name: string; path: string }
export type LocationInfo = Loc & { status: 'ok' | 'missing' | 'readonly'; detail?: string; freeBytes: number | null; totalBytes: number | null }

export const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_')

export function relPath(accountId: string, receivedAt: Date | string, hash: string) {
  const d = new Date(receivedAt)
  return join(safe(accountId), String(d.getUTCFullYear()), String(d.getUTCMonth() + 1).padStart(2, '0'), `${hash}.eml.gz`)
}

// A typed folder path: full path, no "..", inside an allowed parent that is really mounted
export async function checkPath(input: string): Promise<string> {
  const path = input.trim().replace(/\/+$/, '')
  if (!path.startsWith('/')) throw new Error('Type the full folder path, starting with /')
  if (normalize(path) !== path || path.split('/').includes('..')) throw new Error('The path must not contain "..", "./" or double slashes.')
  const parent = cfg.archiveAllowedPaths.find((p) => path.startsWith(`${p}/`))
  if (!parent) throw new Error(`The folder must be inside: ${cfg.archiveAllowedPaths.join(', ')}`)
  try {
    if (!(await stat(parent)).isDirectory()) throw new Error()
  } catch {
    throw new Error(`${parent} is not available to the mail server (not mounted in docker-compose).`)
  }
  return path
}

export async function checkLocation(loc: Loc): Promise<LocationInfo> {
  const base = { ...loc, freeBytes: null as number | null, totalBytes: null as number | null }
  try {
    if (!(await stat(loc.path)).isDirectory()) return { ...base, status: 'missing', detail: 'Not a folder' }
  } catch {
    return { ...base, status: 'missing', detail: 'Folder not found (disk not connected or VPN down?)' }
  }
  let space = { freeBytes: null as number | null, totalBytes: null as number | null }
  try {
    const s = await statfs(loc.path)
    space = { freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize }
  } catch {
    /* free space unknown */
  }
  const probe = join(loc.path, `.write-test-${randomUUID()}`)
  try {
    await writeFile(probe, 'ok')
    await unlink(probe)
  } catch (e) {
    return { ...base, ...space, status: 'readonly', detail: `Can't write here: ${e instanceof Error ? e.message : String(e)}` }
  }
  return { ...base, ...space, status: 'ok' }
}

// Write one email; checked by reading it back. Returns false if it was already there (same fingerprint, readable).
export async function writeEmail(loc: Loc, rel: string, raw: Buffer, hash: string) {
  const path = join(loc.path, rel)
  if (await isIntact(path, hash)) return false
  await mkdir(join(path, '..'), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}`
  await writeFile(tmp, gzipSync(raw, { level: 6 }))
  if (!(await isIntact(tmp, hash))) {
    await rm(tmp, { force: true })
    throw new Error('the written file could not be read back correctly')
  }
  await rename(tmp, path)
  return true
}

export async function isIntact(path: string, hash: string) {
  try {
    return sha256(gunzipSync(await readFile(path))) === hash
  } catch {
    return false
  }
}

// Read an archived email: the active location first, then every other location
export async function readEmail(locs: Loc[], activeId: string, rel: string, hash: string): Promise<Buffer> {
  const ordered = [...locs.filter((l) => l.id === activeId), ...locs.filter((l) => l.id !== activeId)]
  for (const loc of ordered) {
    try {
      const raw = gunzipSync(await readFile(join(loc.path, rel)))
      if (sha256(raw) === hash) return raw
    } catch {
      /* not here: try the next location */
    }
  }
  throw new Error('The archived file is not reachable in any location (disk not connected or VPN down?)')
}

// Keep rule: remove one file from every location
export async function removeEverywhere(locs: Loc[], rel: string) {
  for (const l of locs) await rm(join(l.path, rel), { force: true }).catch(() => {})
}

// Every archive file of a location (relative paths), for Copy
export async function filesOf(loc: Loc): Promise<string[]> {
  const all = (await readdir(loc.path, { recursive: true, withFileTypes: true })) as unknown as { name: string; parentPath?: string; path?: string; isFile(): boolean }[]
  return all.filter((d) => d.isFile() && d.name.endsWith('.eml.gz')).map((d) => join(d.parentPath ?? d.path ?? loc.path, d.name).slice(loc.path.length + 1))
}

// Does this folder hold any archived email? (stops at the first one)
export async function holdsArchive(path: string): Promise<boolean> {
  try {
    const all = (await readdir(path, { recursive: true, withFileTypes: true })) as unknown as { name: string; isFile(): boolean }[]
    return all.some((d) => d.isFile() && d.name.endsWith('.eml.gz'))
  } catch {
    return false
  }
}

// Same email? Same bytes, or the same content once unpacked
export async function sameContent(a: string, b: string) {
  try {
    const [x, y] = await Promise.all([readFile(a), readFile(b)])
    if (x.equals(y)) return true
    return sha256(gunzipSync(x)) === sha256(gunzipSync(y))
  } catch {
    return false
  }
}
