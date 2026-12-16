// Low-level JMAP: session, requests (with retry when busy), upload, download, sender identity.
import { API_BASE } from '../config'

export type Session = {
  apiUrl: string
  uploadUrl: string
  downloadUrl: string
  username: string
  primaryAccounts: Record<string, string>
  accounts: Record<string, { name: string; isPersonal: boolean; accountCapabilities: Record<string, unknown> }>
  capabilities: Record<string, any>
}

export type MethodCall = [string, Record<string, unknown>, string]
export type MethodResponse = [string, any, string]

const USING = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail', 'urn:ietf:params:jmap:submission']
const BUSY_RETRIES = [500, 1500] // wait (ms) before trying again when the server is busy
const BUSY_TEXT = 'The server is busy. Please try again in a moment.'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const UNREACHABLE_TEXT = "Can't reach the mail server. Check your internet connection and try again."

// fetch() that turns "no connection" (TypeError: Failed to fetch) into a clear message
async function send(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init)
  } catch (e) {
    if (e instanceof TypeError) throw new Error(UNREACHABLE_TEXT)
    throw e
  }
}

// Full URLs from the server (https://mail.company.test/...) are turned into paths on web
// (so Vite/Nginx forwards them) or prefixed with API_BASE inside the Capacitor APK.
const localPath = (url: string) => {
  const u = new URL(url, window.location.origin)
  return `${API_BASE}${u.pathname}${u.search}`
}

export async function getSession(token: string): Promise<Session> {
  const r = await send(`${API_BASE}/jmap/session`, { headers: { Authorization: `Bearer ${token}` } })
  if (!r.ok) throw new Error(`Session failed: ${r.status} ${r.statusText}`)
  return r.json()
}

export function mailAccountId(session: Session): string {
  return session.primaryAccounts['urn:ietf:params:jmap:mail']
}

export async function jmap(token: string, session: Session, calls: MethodCall[], extra: string[] = []): Promise<MethodResponse[]> {
  for (let attempt = 0; ; attempt++) {
    const r = await send(localPath(session.apiUrl), {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ using: [...USING, ...extra], methodCalls: calls }),
    })
    const busyHttp = r.status === 429 || r.status === 503
    if (busyHttp && attempt < BUSY_RETRIES.length) {
      await sleep(BUSY_RETRIES[attempt])
      continue
    }
    if (!r.ok) throw new Error(busyHttp ? BUSY_TEXT : `JMAP failed: ${r.status} ${r.statusText}`)

    const responses = (await r.json()).methodResponses as MethodResponse[]
    const busy = responses.some(([name, args]) => name === 'error' && args.type === 'serverUnavailable')
    if (busy && attempt < BUSY_RETRIES.length) {
      await sleep(BUSY_RETRIES[attempt])
      continue
    }

    // Show the real reason (e.g. "tooLarge") instead of only a follow-up error
    const problems: string[] = []
    for (const [name, args] of responses) {
      for (const key of ['notCreated', 'notUpdated', 'notDestroyed']) {
        for (const [id, err] of Object.entries((args?.[key] ?? {}) as Record<string, any>)) {
          problems.push(`${name} "${id}": ${err.type}${err.description ? ` (${err.description})` : ''}`)
        }
      }
      if (name === 'error') {
        problems.push(args.type === 'serverUnavailable' ? BUSY_TEXT : `JMAP error: ${args.type}${args.description ? ` (${args.description})` : ''}`)
        throw new Error(problems.join(' | '))
      }
    }
    if (problems.length) throw new Error(problems.join(' | '))
    return responses
  }
}

// Shared mailboxes (e.g. sales@) the person is a member of: they appear as extra JMAP accounts
export function sharedAccounts(session: Session): { id: string; name: string }[] {
  return Object.entries(session.accounts ?? {})
    .filter(([, a]) => !a.isPersonal && a.accountCapabilities?.['urn:ietf:params:jmap:mail'])
    .map(([id, a]) => ({ id, name: a.name }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export async function uploadBlob(token: string, session: Session, file: File, accountId = mailAccountId(session)): Promise<{ blobId: string; size: number; type: string }> {
  const url = session.uploadUrl.replace('{accountId}', encodeURIComponent(accountId))
  const r = await send(localPath(url), {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  })
  if (!r.ok) throw new Error(`Upload of "${file.name}" failed: ${r.status} ${r.statusText}`)
  return r.json()
}

export async function downloadBlob(token: string, session: Session, blobId: string, name: string, type: string, accountId = mailAccountId(session)): Promise<Blob> {
  const url = session.downloadUrl
    .replace('{accountId}', encodeURIComponent(accountId))
    .replace('{blobId}', encodeURIComponent(blobId))
    .replace('{name}', encodeURIComponent(name))
    .replace('{type}', encodeURIComponent(type || 'application/octet-stream'))
  const r = await send(localPath(url), { headers: { Authorization: `Bearer ${token}` } })
  if (!r.ok) throw new Error(`Download of "${name}" failed: ${r.status} ${r.statusText}`)
  return r.blob()
}

// Finds the sender identity for this address, or creates it the first time.
// For a shared mailbox (e.g. sales@) the identity lives in that shared account.
export async function getIdentityId(token: string, session: Session, email: string, name: string, accountId = mailAccountId(session)): Promise<string> {
  const [[, res]] = await jmap(token, session, [['Identity/get', { accountId, ids: null }, 'i']])
  const found = (res.list as { id: string; email: string }[]).find((i) => i.email.toLowerCase() === email.toLowerCase())
  if (found) return found.id
  const [[, created]] = await jmap(token, session, [['Identity/set', { accountId, create: { me: { name, email } } }, 'n']])
  const id = created.created?.me?.id
  if (!id) throw new Error('Could not create sender identity')
  return id
}
