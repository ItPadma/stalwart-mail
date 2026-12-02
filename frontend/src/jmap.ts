// Small JMAP client: one function per request, always through our own address (/jmap).

export type Session = {
  apiUrl: string
  username: string
  primaryAccounts: Record<string, string>
}

export type MethodCall = [string, Record<string, unknown>, string]
export type MethodResponse = [string, any, string]

const USING = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail']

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
  for (const [name, args] of data.methodResponses as MethodResponse[]) {
    if (name === 'error') throw new Error(`JMAP error: ${args.type}${args.description ? ` (${args.description})` : ''}`)
  }
  return data.methodResponses
}
