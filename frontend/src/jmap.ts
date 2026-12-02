// Small JMAP client: one function per request, always through our own address (/jmap).

export type Session = {
  apiUrl: string
  uploadUrl: string
  downloadUrl: string
  username: string
  primaryAccounts: Record<string, string>
  capabilities: Record<string, any>
}

export type MethodCall = [string, Record<string, unknown>, string]
export type MethodResponse = [string, any, string]

const USING = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail', 'urn:ietf:params:jmap:submission']

export async function getSession(token: string): Promise<Session> {
  const r = await fetch('/jmap/session', { headers: { Authorization: `Bearer ${token}` } })
  if (!r.ok) throw new Error(`Session failed: ${r.status} ${r.statusText}`)
  return r.json()
}

export function mailAccountId(session: Session): string {
  return session.primaryAccounts['urn:ietf:params:jmap:mail']
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const BUSY_RETRIES = [500, 1500] // wait times before trying again when the server is busy

export async function jmap(token: string, session: Session, calls: MethodCall[]): Promise<MethodResponse[]> {
  // The session gives a full URL (https://mail.company.test/jmap/); keep only the path
  // so the browser stays on our own address and Vite/Nginx forwards it.
  const path = new URL(session.apiUrl, window.location.origin).pathname

  for (let attempt = 0; ; attempt++) {
    const r = await fetch(path, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ using: USING, methodCalls: calls }),
    })
    const busyHttp = r.status === 429 || r.status === 503
    if (busyHttp && attempt < BUSY_RETRIES.length) {
      await sleep(BUSY_RETRIES[attempt])
      continue
    }
    if (!r.ok) throw new Error(busyHttp ? 'The server is busy. Please try again in a moment.' : `JMAP failed: ${r.status} ${r.statusText}`)
    const data = await r.json()
    const responses = data.methodResponses as MethodResponse[]

    const busy = responses.some(([name, args]) => name === 'error' && args.type === 'serverUnavailable')
    if (busy && attempt < BUSY_RETRIES.length) {
      await sleep(BUSY_RETRIES[attempt])
      continue
    }

    // Collect "not created / not updated" reasons so the real cause is shown, not only a follow-up error
    const problems: string[] = []
    for (const [name, args] of responses) {
      for (const key of ['notCreated', 'notUpdated', 'notDestroyed']) {
        for (const [id, err] of Object.entries((args?.[key] ?? {}) as Record<string, any>)) {
          problems.push(`${name} "${id}": ${err.type}${err.description ? ` (${err.description})` : ''}`)
        }
      }
      if (name === 'error') {
        problems.push(
          args.type === 'serverUnavailable'
            ? 'The server is busy. Please try again in a moment.'
            : `JMAP error: ${args.type}${args.description ? ` (${args.description})` : ''}`,
        )
        throw new Error(problems.join(' | '))
      }
    }
    return responses
  }
}

// Uploads one file and returns its blobId (used as an attachment in Email/set).
export async function uploadBlob(token: string, session: Session, file: File): Promise<{ blobId: string; size: number; type: string }> {
  const url = session.uploadUrl.replace('{accountId}', encodeURIComponent(mailAccountId(session)))
  const path = new URL(url, window.location.origin).pathname
  const r = await fetch(path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  })
  if (!r.ok) throw new Error(`Upload of "${file.name}" failed: ${r.status} ${r.statusText}`)
  return r.json()
}

// Finds the sender identity for this address, or creates it the first time.
export async function getIdentityId(token: string, session: Session, email: string, name: string): Promise<string> {
  const acc = mailAccountId(session)
  const [[, res]] = await jmap(token, session, [['Identity/get', { accountId: acc, ids: null }, 'i']])
  const found = (res.list as { id: string; email: string }[]).find((i) => i.email.toLowerCase() === email.toLowerCase())
  if (found) return found.id
  const [[, created]] = await jmap(token, session, [['Identity/set', { accountId: acc, create: { me: { name, email } } }, 'n']])
  const id = created.created?.me?.id
  if (!id) throw new Error(`Could not create sender identity: ${JSON.stringify(created.notCreated?.me)}`)
  return id
}

// Downloads a stored file (attachment or inline image) with our login token.
export async function downloadBlob(token: string, session: Session, blobId: string, name: string, type: string): Promise<Blob> {
  const url = session.downloadUrl
    .replace('{accountId}', encodeURIComponent(mailAccountId(session)))
    .replace('{blobId}', encodeURIComponent(blobId))
    .replace('{name}', encodeURIComponent(name))
    .replace('{type}', encodeURIComponent(type || 'application/octet-stream'))
  const u = new URL(url, window.location.origin)
  const r = await fetch(u.pathname + u.search, { headers: { Authorization: `Bearer ${token}` } })
  if (!r.ok) throw new Error(`Download of "${name}" failed: ${r.status} ${r.statusText}`)
  return r.blob()
}
