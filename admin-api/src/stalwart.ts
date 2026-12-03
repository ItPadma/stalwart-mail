import { cfg } from './config.js'

// Stalwart management API (JMAP with the urn:stalwart:jmap capability), using an API key
type Call = [string, Record<string, unknown>, string]
const USING = ['urn:ietf:params:jmap:core', 'urn:stalwart:jmap']
const MAIL = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail']

async function call(calls: Call[], using = USING): Promise<[string, any, string][]> {
  const r = await fetch(`${cfg.stalwartUrl}/jmap/`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.stalwartApiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ using, methodCalls: calls }),
  })
  if (!r.ok) throw new Error(`Stalwart API: ${r.status} ${r.statusText}`)
  const responses = (await r.json()).methodResponses as [string, any, string][]
  for (const [name, args] of responses) {
    if (name === 'error') throw new Error(`Stalwart: ${args.type}${args.description ? ` (${args.description})` : ''}`)
    for (const key of ['notCreated', 'notUpdated', 'notDestroyed']) {
      for (const [id, err] of Object.entries((args?.[key] ?? {}) as Record<string, any>)) {
        throw new Error(`Stalwart ${name} "${id}": ${err.type}${err.description ? ` (${err.description})` : ''}`)
      }
    }
  }
  return responses
}

let cachedDomainId: string | null = null

// Id of our mail domain (company.test)
export async function mailDomainId(): Promise<string> {
  if (cachedDomainId) return cachedDomainId
  const res = await call([
    ['x:Domain/query', { filter: {} }, 'q'],
    ['x:Domain/get', { '#ids': { resultOf: 'q', name: 'x:Domain/query', path: '/ids' } }, 'g'],
  ])
  const found = (res[1][1].list as { id: string; name: string }[]).find((d) => d.name === cfg.mailDomain)
  if (!found) throw new Error(`Domain ${cfg.mailDomain} not found in Stalwart`)
  cachedDomainId = found.id
  return found.id
}

export type StalwartAccount = {
  id: string
  name: string
  domainId: string
  description?: string | null
  quotas?: { maxDiskQuota?: number }
  usedDiskQuota?: number
}

// Accounts of our domain (users and shared mailboxes)
export async function listAccounts(): Promise<StalwartAccount[]> {
  const domainId = await mailDomainId()
  const res = await call([
    ['x:Account/query', { filter: { domainId }, limit: 500 }, 'q'],
    [
      'x:Account/get',
      { '#ids': { resultOf: 'q', name: 'x:Account/query', path: '/ids' }, properties: ['name', 'domainId', 'description', 'quotas', 'usedDiskQuota'] },
      'g',
    ],
  ])
  return res[1][1].list
}

// New mailbox for a person. No password here: people sign in through Keycloak.
export async function createUser(input: { name: string; description: string; quotaBytes: number }): Promise<string> {
  const domainId = await mailDomainId()
  const res = await call([
    [
      'x:Account/set',
      {
        create: {
          new1: {
            '@type': 'User',
            name: input.name,
            domainId,
            description: input.description,
            quotas: { maxDiskQuota: input.quotaBytes },
            roles: { '@type': 'User' },
            permissions: { '@type': 'Inherit' },
          },
        },
      },
      'c',
    ],
  ])
  return res[0][1].created.new1.id
}

// Change some fields of an account (e.g. quota, or the name for a leaver)
export async function updateAccount(id: string, patch: Record<string, unknown>) {
  await call([['x:Account/set', { update: { [id]: patch } }, 'u']])
}

export async function destroyAccount(id: string) {
  await call([['x:Account/set', { destroy: [id] }, 'd']])
}

// ---------- Reading another person's mail (needs the Impersonate permission on the API key) ----------

const NO_ACCESS = "Stalwart refused to open this mailbox. Give the admin API key the 'Impersonate' permission in Stalwart and try again."

async function mailCall(calls: Call[]) {
  try {
    return await call(calls, MAIL)
  } catch (e) {
    const msg = String(e)
    if (/forbidden|accountNotFound|401|403/i.test(msg)) throw new Error(NO_ACCESS)
    throw e
  }
}

export type ArchiveFolder = { id: string; path: string }
export type ArchiveEmail = { id: string; blobId: string; mailboxIds: Record<string, boolean>; receivedAt: string; subject: string | null }

const ROLE_NAME: Record<string, string> = { inbox: 'Inbox', sent: 'Sent', drafts: 'Drafts', trash: 'Trash', junk: 'Spam', archive: 'Archive' }

// All folders of an account, with full paths like "Projects/2025"
export async function folders(accountId: string): Promise<ArchiveFolder[]> {
  const res = await mailCall([['Mailbox/get', { accountId, properties: ['name', 'parentId', 'role'] }, 'm']])
  const list = res[0][1].list as { id: string; name: string; parentId: string | null; role: string | null }[]
  const byId = new Map(list.map((m) => [m.id, m]))
  const pathOf = (m: (typeof list)[number]): string => {
    const own = (m.role && ROLE_NAME[m.role]) || m.name
    const parent = m.parentId ? byId.get(m.parentId) : undefined
    return parent ? `${pathOf(parent)}/${own}` : own
  }
  return list.map((m) => ({ id: m.id, path: pathOf(m) }))
}

// One page of emails (oldest first), so huge mailboxes are read in steps
export async function emailPage(accountId: string, position: number, limit = 200): Promise<ArchiveEmail[]> {
  const res = await mailCall([
    ['Email/query', { accountId, sort: [{ property: 'receivedAt', isAscending: true }], position, limit }, 'q'],
    ['Email/get', { accountId, '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' }, properties: ['blobId', 'mailboxIds', 'receivedAt', 'subject'] }, 'g'],
  ])
  return res[1][1].list
}

// The original message (.eml, with all attachments) as a stream
export async function rawMessage(accountId: string, blobId: string) {
  const r = await fetch(`${cfg.stalwartUrl}/jmap/download/${encodeURIComponent(accountId)}/${encodeURIComponent(blobId)}/message.eml?accept=message/rfc822`, {
    headers: { Authorization: `Bearer ${cfg.stalwartApiKey}` },
  })
  if (r.status === 401 || r.status === 403) throw new Error(NO_ACCESS)
  if (!r.ok || !r.body) throw new Error(`Stalwart download: ${r.status} ${r.statusText}`)
  return r.body as unknown as AsyncIterable<Uint8Array>
}
