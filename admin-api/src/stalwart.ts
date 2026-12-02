import { cfg } from './config.js'

// Stalwart management API (JMAP with the urn:stalwart:jmap capability), using an API key
type Call = [string, Record<string, unknown>, string]
const USING = ['urn:ietf:params:jmap:core', 'urn:stalwart:jmap']

async function call(calls: Call[]): Promise<[string, any, string][]> {
  const r = await fetch(`${cfg.stalwartUrl}/jmap/`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.stalwartApiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ using: USING, methodCalls: calls }),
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

export async function destroyAccount(id: string) {
  await call([['x:Account/set', { destroy: [id] }, 'd']])
}
