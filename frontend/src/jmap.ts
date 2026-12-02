// Small JMAP client: one function per request, always through our own address (/jmap).

export type Session = {
  apiUrl: string
  uploadUrl: string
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

export async function jmap(token: string, session: Session, calls: MethodCall[]): Promise<MethodResponse[]> {
  // The session gives a full URL (https://mail.company.test/jmap/); keep only the path
  // so the browser stays on our own address and Vite/Nginx forwards it.
  const path = new URL(session.apiUrl, window.location.origin).pathname
  const r = await fetch(path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ using: USING, methodCalls: calls }),
  })
  if (!r.ok) throw new Error(`JMAP failed: ${r.status} ${r.statusText}`)
  const data = await r.json()
  // Collect "not created / not updated" reasons so the real cause is shown, not only a follow-up error
  const problems: string[] = []
  for (const [name, args] of data.methodResponses as MethodResponse[]) {
    for (const key of ['notCreated', 'notUpdated', 'notDestroyed']) {
      for (const [id, err] of Object.entries((args?.[key] ?? {}) as Record<string, any>)) {
        problems.push(`${name} "${id}": ${err.type}${err.description ? ` (${err.description})` : ''}`)
      }
    }
    if (name === 'error') {
      problems.push(`JMAP error: ${args.type}${args.description ? ` (${args.description})` : ''}`)
      throw new Error(problems.join(' | '))
    }
  }
  return data.methodResponses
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
