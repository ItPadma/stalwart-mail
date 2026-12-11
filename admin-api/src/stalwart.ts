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

// ---------- Shared mailboxes (Stalwart "Group" accounts) ----------

export type StalwartGroup = { id: string; name: string; description?: string | null; quotas?: { maxDiskQuota?: number }; usedDiskQuota?: number }

export async function listGroups(): Promise<StalwartGroup[]> {
  const domainId = await mailDomainId()
  const res = await call([
    ['x:Account/query', { filter: { domainId }, limit: 1000 }, 'q'],
    ['x:Account/get', { '#ids': { resultOf: 'q', name: 'x:Account/query', path: '/ids' } }, 'g'],
  ])
  return (res[1][1].list as (StalwartGroup & { '@type'?: string })[]).filter((a) => a['@type'] === 'Group')
}

export async function createGroup(input: { name: string; description: string; quotaBytes: number }): Promise<string> {
  const domainId = await mailDomainId()
  const res = await call([
    [
      'x:Account/set',
      {
        create: {
          g1: {
            '@type': 'Group',
            name: input.name,
            domainId,
            ...(input.description ? { description: input.description } : {}), // empty text is refused
            roles: { '@type': 'Default' },
            permissions: { '@type': 'Inherit' },
            quotas: { maxDiskQuota: input.quotaBytes },
          },
        },
      },
      'c',
    ],
  ])
  return res[0][1].created.g1.id
}

// Put a person in a shared mailbox (or take them out) directly in Stalwart.
// Keycloak groups are also updated, but Stalwart doesn't always drop a membership when the
// login stops listing the group, so removal must happen here too.
export async function setGroupMember(userAccountId: string, groupId: string, member: boolean) {
  const res = await call([['x:Account/get', { ids: [userAccountId], properties: ['memberGroupIds'] }, 'g']])
  const current = res[0][1].list?.[0]?.memberGroupIds as string[] | Record<string, boolean> | null | undefined
  let next: string[] | Record<string, boolean>
  if (Array.isArray(current)) {
    next = member ? [...new Set([...current, groupId])] : current.filter((id) => id !== groupId)
  } else {
    next = { ...(current ?? {}) }
    if (member) next[groupId] = true
    else delete next[groupId]
  }
  await call([['x:Account/set', { update: { [userAccountId]: { memberGroupIds: next } } }, 'u']])
}

// ---------- Team lists (Stalwart "MailingList": one address -> many recipients, no shared inbox) ----------

export type MailingList = { id: string; name: string; description?: string | null; recipients?: Record<string, boolean> }

export async function listMailingLists(): Promise<MailingList[]> {
  const res = await call([
    ['x:MailingList/query', { filter: {}, limit: 1000 }, 'q'],
    ['x:MailingList/get', { '#ids': { resultOf: 'q', name: 'x:MailingList/query', path: '/ids' } }, 'g'],
  ])
  return res[1][1].list
}

export async function createMailingList(input: { name: string; description: string }): Promise<string> {
  const domainId = await mailDomainId()
  const res = await call([['x:MailingList/set', { create: { l1: { name: input.name, domainId, ...(input.description ? { description: input.description } : {}), recipients: {} } } }, 'c']])
  return res[0][1].created.l1.id
}

export async function updateMailingList(id: string, patch: Record<string, unknown>) {
  await call([['x:MailingList/set', { update: { [id]: patch } }, 'u']])
}

export async function destroyMailingList(id: string) {
  await call([['x:MailingList/set', { destroy: [id] }, 'd']])
}

export async function setListRecipients(id: string, emails: string[]) {
  const recipients = Object.fromEntries(emails.map((e) => [e.toLowerCase(), true]))
  await call([['x:MailingList/set', { update: { [id]: { recipients } } }, 'u']])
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

// ---------- Quarantine helpers ----------

// Stalwart's own list of dangerous attachment types (Settings › Spam Filter › Lists › File Extensions, "Bad").
// One list for everything: change it there and quarantine follows within a minute.
let badCache: { at: number; set: Set<string> } | null = null
export async function badExtensions(): Promise<Set<string>> {
  if (badCache && Date.now() - badCache.at < 60_000) return badCache.set
  const res = await call([['x:SpamFileExtension/get', { ids: null }, 'g']])
  const list = res[0][1].list as { extension?: string | string[]; isBad?: boolean }[]
  const set = new Set<string>()
  for (const x of list) if (x.isBad) for (const e of [x.extension].flat()) if (e) set.add(String(e).toLowerCase().replace(/^\./, ''))
  badCache = { at: Date.now(), set }
  return set
}

// Which account receives mail for this address? People and shared accounts (groups) by name@domain.
export async function accountForAddress(address: string): Promise<string | null> {
  const [local, domain] = address.toLowerCase().split('@')
  if (domain !== cfg.mailDomain.toLowerCase()) return null
  const users = await listAccounts()
  const user = users.find((a) => a.name.toLowerCase() === local)
  if (user) return user.id
  const group = (await listGroups()).find((g) => g.name.toLowerCase() === local)
  return group?.id ?? null
}

async function uploadRaw(accountId: string, raw: Buffer): Promise<string> {
  const r = await fetch(`${cfg.stalwartUrl}/jmap/upload/${encodeURIComponent(accountId)}/`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.stalwartApiKey}`, 'Content-Type': 'message/rfc822' },
    body: new Uint8Array(raw),
  })
  if (r.status === 401 || r.status === 403) throw new Error(NO_ACCESS)
  if (!r.ok) throw new Error(`Stalwart upload: ${r.status} ${r.statusText}`)
  return ((await r.json()) as { blobId: string }).blobId
}

async function mailboxByRole(accountId: string, role: string): Promise<string> {
  const res = await mailCall([['Mailbox/get', { accountId, properties: ['role'] }, 'm']])
  const box = (res[0][1].list as { id: string; role: string | null }[]).find((m) => m.role === role)
  if (!box) throw new Error(`No ${role} folder in account ${accountId}`)
  return box.id
}

// Release of an INCOMING email: put the original straight into the recipient's Inbox
export async function importToInbox(accountId: string, raw: Buffer, receivedAt: string) {
  const blobId = await uploadRaw(accountId, raw)
  const inbox = await mailboxByRole(accountId, 'inbox')
  await mailCall([['Email/import', { accountId, emails: { e1: { blobId, mailboxIds: { [inbox]: true }, keywords: {}, receivedAt } } }, 'i']])
}

// Release of an OUTGOING email: send it as the original sender, to the original recipients.
// The raw message carries a release mark, so the scan hook lets it through this time.
export async function submitAs(accountId: string, raw: Buffer, from: string, rcptTo: string[]) {
  const blobId = await uploadRaw(accountId, raw)
  const [drafts, sent] = await Promise.all([mailboxByRole(accountId, 'drafts'), mailboxByRole(accountId, 'sent')])
  const using = [...MAIL, 'urn:ietf:params:jmap:submission']
  const ids = await call([['Identity/get', { accountId }, 'i']], using)
  const identities = ids[0][1].list as { id: string; email: string }[]
  let identity = identities.find((i) => i.email.toLowerCase() === from.toLowerCase()) ?? identities[0]
  if (!identity) {
    // a fresh account (e.g. the system sender) has no identity yet: create one
    const made = await call([['Identity/set', { accountId, create: { i1: { name: 'Mail system', email: from } } }, 'c']], using)
    const id = made[0][1]?.created?.i1?.id as string | undefined
    if (!id) throw new Error(`No sender identity for ${from}`)
    identity = { id, email: from }
  }
  await call(
    [
      ['Email/import', { accountId, emails: { e1: { blobId, mailboxIds: { [drafts]: true }, keywords: { $draft: true, $seen: true } } } }, 'i'],
      [
        'EmailSubmission/set',
        {
          accountId,
          create: { s1: { emailId: '#e1', identityId: identity.id, envelope: { mailFrom: { email: from }, rcptTo: rcptTo.map((email) => ({ email })) } } },
          onSuccessUpdateEmail: { '#s1': { [`mailboxIds/${drafts}`]: null, [`mailboxIds/${sent}`]: true, 'keywords/$draft': null } },
        },
        's',
      ],
    ],
    using,
  )
}

// ---------------------------------------------------------------- mail queue (Admin › Monitoring)
// How many messages wait to be delivered, and how long the oldest one waits.
// The queue object's name is tried from a short list (it differs between Stalwart versions); the one
// that answers is remembered. If none answers, the check reports "unknown" instead of alerting.
let queueObject: string | null = null
const QUEUE_OBJECTS = ['x:QueuedMessage', 'x:QueueMessage', 'x:MessageQueue', 'x:Queue']
const DATE_KEYS = ['created', 'createdAt', 'receivedAt', 'queuedAt', 'arrivedAt', 'date']

function messageTime(m: Record<string, unknown>): number | null {
  for (const k of DATE_KEYS) {
    const v = m[k]
    if (typeof v === 'string' && !Number.isNaN(Date.parse(v))) return Date.parse(v)
    if (typeof v === 'number') return v > 1e12 ? v : v * 1000 // milliseconds or seconds
  }
  return null
}

export async function queueOverview(): Promise<{ known: boolean; waiting: number; oldestMinutes: number | null; detail: string }> {
  let lastError = 'no queue object answered'
  for (const name of queueObject ? [queueObject] : QUEUE_OBJECTS) {
    try {
      const res = await call([
        [`${name}/query`, { filter: {}, limit: 1000 }, 'q'],
        [`${name}/get`, { '#ids': { resultOf: 'q', name: `${name}/query`, path: '/ids' } }, 'g'],
      ])
      queueObject = name
      const list = (res.find((r) => r[2] === 'g')?.[1]?.list ?? []) as Record<string, unknown>[]
      const times = list.map(messageTime).filter((t): t is number => t !== null)
      const oldest = times.length ? Math.min(...times) : null
      return { known: true, waiting: list.length, oldestMinutes: oldest === null ? (list.length ? null : 0) : Math.floor((Date.now() - oldest) / 60_000), detail: name }
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e)
      if (queueObject) queueObject = null // try the whole list again next time
    }
  }
  return { known: false, waiting: 0, oldestMinutes: null, detail: `Can't read the mail queue: ${lastError}` }
}

// ---------------------------------------------------------------- app passwords (phones, Outlook, Thunderbird: IMAP/SMTP)
// Mail apps can't sign in through Keycloak, so they use an app password: made by Stalwart ("app_…"),
// shown once, only its hash is kept. The admin API key creates them on the person's behalf
// (needs Impersonate + the App password permissions in Stalwart).
export const MAX_APP_PASSWORDS = 5
export type AppPassword = { id: string; description: string; createdAt?: string | null; expiresAt?: string | null }

const NO_APP_ACCESS =
  "Stalwart refused to manage app passwords. Give the admin API key the 'Impersonate' permission and the App password permissions (create, get, query, destroy) in Stalwart."

async function appCall(calls: Call[]) {
  try {
    return await call(calls)
  } catch (e) {
    if (/forbidden|accountNotFound|401|403/i.test(String(e))) throw new Error(NO_APP_ACCESS)
    throw e
  }
}

export async function listAppPasswords(accountId: string): Promise<AppPassword[]> {
  const res = await appCall([
    ['x:AppPassword/query', { accountId, filter: {} }, 'q'],
    ['x:AppPassword/get', { accountId, '#ids': { resultOf: 'q', name: 'x:AppPassword/query', path: '/ids' }, properties: ['description', 'createdAt', 'expiresAt'] }, 'g'],
  ])
  return ((res[1][1].list ?? []) as AppPassword[]).sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))
}

// The secret comes back only here, once
export async function createAppPassword(accountId: string, description: string): Promise<{ id: string; secret: string }> {
  const res = await appCall([['x:AppPassword/set', { accountId, create: { a1: { description, permissions: { '@type': 'Inherit' }, allowedIps: {} } } }, 'c']])
  const made = res[0][1]?.created?.a1 as { id?: string; secret?: string } | undefined
  if (!made?.id || !made.secret) throw new Error('Stalwart created the app password but did not return it. Delete it and try again.')
  return { id: made.id, secret: made.secret }
}

export async function destroyAppPasswords(accountId: string, ids: string[]) {
  if (ids.length) await appCall([['x:AppPassword/set', { accountId, destroy: ids }, 'd']])
}

// All of them (lost phone, suspended, deactivated). Returns how many were removed.
export async function removeAllAppPasswords(accountId: string) {
  const list = await listAppPasswords(accountId)
  await destroyAppPasswords(accountId, list.map((p) => p.id))
  return list.length
}

// A person's own mailbox (user account, not a shared one) by username
export async function userAccountId(username: string): Promise<string | null> {
  const name = username.toLowerCase()
  return (await listAccounts()).find((a) => a.name.toLowerCase() === name)?.id ?? null
}

// ---------------------------------------------------------------- archive (Admin › Archive)
// Old mail leaves the mailbox only after its file is written and checked (see archive/engine.ts).
export type ArchiveCandidate = {
  id: string
  blobId: string
  mailboxIds: Record<string, boolean>
  receivedAt: string
  subject: string | null
  from: { name?: string | null; email?: string | null }[] | null
  to: { name?: string | null; email?: string | null }[] | null
  cc: { name?: string | null; email?: string | null }[] | null
  size: number
  hasAttachment: boolean
}
export type MailboxInfo = { id: string; name: string; parentId: string | null; role: string | null }

export async function mailboxList(accountId: string): Promise<MailboxInfo[]> {
  const res = await mailCall([['Mailbox/get', { accountId, properties: ['name', 'parentId', 'role'] }, 'm']])
  return res[0][1].list
}

// Emails received before `before`, oldest first, not only in Trash/Spam, never ones restored from the archive
export async function oldEmails(accountId: string, before: string, skipMailboxes: string[], position: number, limit = 25): Promise<ArchiveCandidate[]> {
  const conditions: Record<string, unknown>[] = [{ before }, { notKeyword: '$restored' }]
  if (skipMailboxes.length) conditions.push({ inMailboxOtherThan: skipMailboxes })
  const res = await mailCall([
    ['Email/query', { accountId, filter: { operator: 'AND', conditions }, sort: [{ property: 'receivedAt', isAscending: true }], position, limit }, 'q'],
    [
      'Email/get',
      {
        accountId,
        '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' },
        properties: ['blobId', 'mailboxIds', 'receivedAt', 'subject', 'from', 'to', 'cc', 'size', 'hasAttachment'],
      },
      'g',
    ],
  ])
  return res[1][1].list
}

export async function rawBuffer(accountId: string, blobId: string): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const c of await rawMessage(accountId, blobId)) chunks.push(Buffer.from(c))
  return Buffer.concat(chunks)
}

export async function destroyEmails(accountId: string, ids: string[]) {
  if (ids.length) await mailCall([['Email/set', { accountId, destroy: ids }, 'd']])
}

// Restore: back into the folder it came from ("Projects/2024"); if that folder is gone, into "Restored".
// Marked $restored so the next archive run leaves it in the mailbox.
export async function restoreEmail(accountId: string, raw: Buffer, receivedAt: string, folderPath: string) {
  const boxes = await mailboxList(accountId)
  const byId = new Map(boxes.map((m) => [m.id, m]))
  const pathOf = (m: MailboxInfo): string => {
    const own = (m.role && ROLE_NAME[m.role]) || m.name
    const parent = m.parentId ? byId.get(m.parentId) : undefined
    return parent ? `${pathOf(parent)}/${own}` : own
  }
  const found = boxes.find((m) => pathOf(m).toLowerCase() === folderPath.toLowerCase())?.id
  let target = found
  if (!target) {
    target = boxes.find((m) => !m.parentId && m.name === 'Restored')?.id
    if (!target) {
      const made = await mailCall([['Mailbox/set', { accountId, create: { r1: { name: 'Restored', parentId: null } } }, 'c']])
      target = made[0][1]?.created?.r1?.id as string | undefined
      if (!target) throw new Error('Could not create the "Restored" folder')
    }
  }
  const blobId = await uploadRaw(accountId, raw)
  await mailCall([['Email/import', { accountId, emails: { e1: { blobId, mailboxIds: { [target]: true }, keywords: { $seen: true, $restored: true }, receivedAt } } }, 'i']])
  return found ? folderPath : 'Restored'
}

// ---------------------------------------------------------------- calendar (Staff › Deactivate warning)
// Upcoming meetings (with guests) that this person organises, from their own calendar
export async function organisedMeetings(accountId: string, email: string): Promise<{ title: string; start: string; repeats: boolean }[]> {
  const using = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:calendars']
  const after = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
  const res = await call(
    [
      // all events, then: upcoming ones, or repeating ones that may still run (the date filter only sees a series' first date)
      ['CalendarEvent/query', { accountId, limit: 500 }, 'q'],
      ['CalendarEvent/get', { accountId, '#ids': { resultOf: 'q', name: 'CalendarEvent/query', path: '/ids' } }, 'g'], // whole events (a properties list drops recurrenceRules)
    ],
    using,
  )
  const me = email.toLowerCase()
  type P = { email?: string; calendarAddress?: string; roles?: Record<string, boolean> }
  const mail = (p: P) => (p.email ?? p.calendarAddress?.replace(/^mailto:/i, '') ?? '').toLowerCase()
  const today = after.slice(0, 10)
  return ((res[1][1]?.list ?? []) as { title?: string; start: string; participants?: Record<string, P>; organizerCalendarAddress?: string; recurrenceRules?: { until?: string }[] }[])
    .filter((e) => (e.recurrenceRules?.length ? !e.recurrenceRules[0].until || e.recurrenceRules[0].until.slice(0, 10) >= today : e.start.slice(0, 10) >= today))
    .filter((e) => {
      const people = Object.values(e.participants ?? {})
      const owner = people.find((p) => p.roles?.owner)
      const org = owner ? mail(owner) : (e.organizerCalendarAddress ?? '').replace(/^mailto:/i, '').toLowerCase()
      return org === me && people.some((p) => !p.roles?.owner)
    })
    .map((e) => ({ title: e.title || '(no title)', start: e.start, repeats: !!e.recurrenceRules?.length }))
    .sort((a, b) => a.start.localeCompare(b.start))
}

// Any JMAP methods on any account, e.g. Sieve or calendars (throws on an error or a refused change)
export const jmapCall = (calls: Call[], using: string[]) => call(calls, using)

// A small file (a Sieve script) for SieveScript/set
export async function uploadText(accountId: string, text: string, type: string): Promise<string> {
  const r = await fetch(`${cfg.stalwartUrl}/jmap/upload/${encodeURIComponent(accountId)}/`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.stalwartApiKey}`, 'Content-Type': type },
    body: text,
  })
  if (!r.ok) throw new Error(`Stalwart upload: ${r.status} ${r.statusText}`)
  return ((await r.json()) as { blobId: string }).blobId
}

// Calendar methods on any account (admin-api reminders); throws only on a whole-request failure
export async function calendarCall(calls: Call[]) {
  return call(calls, ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:calendars'])
}
