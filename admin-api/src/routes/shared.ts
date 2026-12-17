import { readFile, writeFile } from 'node:fs/promises'
import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { audit } from '../audit.js'
import { requireRole, type Admin } from '../auth.js'
import { cfg, ROLES } from '../config.js'
import { kc } from '../keycloak.js'
import { createGroup, createMailingList, destroyAccount, destroyMailingList, folders, listAccounts, listGroups, listMailingLists, setGroupMember, setListRecipients, updateAccount, updateMailingList } from '../stalwart.js'
import { createExportLink } from './export.js'

// Shared mailboxes (e.g. sales@) and team lists (e.g. all-staff@).
//
// Shared mailbox = a Stalwart Group account + a Keycloak group with the SAME name.
// Membership lives in Keycloak: people sign in through Keycloak, and Stalwart reads their
// groups from the login (Claim Groups = "groups"). Changes apply at the member's next sign-in
// or token refresh (a few minutes).
//
// Team list = a Stalwart MailingList (recipients). Stalwart has no "who may send" setting,
// so allowed senders are kept here (lists.json) and enforced by a server rule that is set up
// in the final server setup.

export const shared = Router()
const GB = 1024 * 1024 * 1024
const ADMINS = [ROLES.superAdmin, ROLES.admin]
const VIEW = [ROLES.superAdmin, ROLES.admin, ROLES.helpdesk]
const LEFT_PREFIX = 'left-'
const Name = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+([._-][a-z0-9]+)*$/, 'Use letters, numbers, dots or dashes')
  .max(64)
  .refine((s) => !s.startsWith(LEFT_PREFIX), `Names cannot start with "${LEFT_PREFIX}"`)
const New = z.object({ name: Name, description: z.string().trim().max(120).default('') })
const Emails = z.object({
  emails: z
    .array(
      z
        .string()
        .trim()
        .toLowerCase()
        .email()
        .refine((e) => e.endsWith(`@${cfg.mailDomain.toLowerCase()}`), `Only @${cfg.mailDomain} addresses are allowed`)
        .refine((e) => !e.startsWith(LEFT_PREFIX), `Deactivated ("${LEFT_PREFIX}") addresses cannot be added`),
    )
    .max(2000),
})

const person = (u: { id?: string; username?: string; email?: string; firstName?: string; lastName?: string }) => ({
  id: u.id!,
  username: u.username ?? '',
  email: u.email ?? `${u.username}@${cfg.mailDomain}`,
  name: `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() || u.username || '',
})

async function kcGroup(name: string) {
  const client = await kc()
  const found = (await client.groups.find({ search: name, max: 50 })).find((g) => g.name === name)
  return { client, group: found }
}

// Is this address already used by a person, shared mailbox or list?
async function nameTaken(name: string) {
  const [accounts, lists] = await Promise.all([listAccounts(), listMailingLists()])
  return accounts.some((a) => a.name.toLowerCase() === name || a.name.toLowerCase() === `left-${name}`) || lists.some((l) => l.name.toLowerCase() === name)
}

// ---------- Shared mailboxes ----------

shared.get('/mailboxes', requireRole(...VIEW), async (_req, res) => {
  const client = await kc()
  const groups = await listGroups()
  const out = await Promise.all(
    groups.map(async (g) => {
      const kg = (await client.groups.find({ search: g.name, max: 50 })).find((x) => x.name === g.name)
      const members = kg?.id ? await client.groups.listMembers({ id: kg.id, max: 1000 }) : []
      return {
        name: g.name,
        email: `${g.name}@${cfg.mailDomain}`,
        description: g.description ?? '',
        quotaBytes: g.quotas?.maxDiskQuota ?? null,
        usedBytes: g.usedDiskQuota ?? 0,
        linked: !!kg, // false: exists in Stalwart but has no Keycloak group yet (fixed by adding a member)
        members: members.map(person).sort((a, b) => a.name.localeCompare(b.name)),
      }
    }),
  )
  res.json(out.sort((a, b) => a.name.localeCompare(b.name)))
})

shared.post('/mailboxes', requireRole(...ADMINS), async (req, res) => {
  const admin = res.locals.admin as Admin
  const parsed = New.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues.map((i) => i.message).join('; ') })
  const { name, description } = parsed.data
  const email = `${name}@${cfg.mailDomain}`
  if (await nameTaken(name)) return res.status(409).json({ error: `${email} is already used` })

  const { client, group } = await kcGroup(name)
  let createdKc: string | undefined
  try {
    if (!group) createdKc = (await client.groups.create({ name })).id
    await createGroup({ name, description, quotaBytes: cfg.defaultSharedQuotaGB * GB })
  } catch (e) {
    if (createdKc) await client.groups.del({ id: createdKc }).catch(() => {}) // undo
    await audit(admin, 'shared.create', email, 'failed', String(e))
    throw e
  }
  await audit(admin, 'shared.create', email, 'ok')
  res.status(201).json({ name, email })
})

// Add / remove a member (Keycloak group membership)
for (const action of ['add', 'remove'] as const) {
  const handler = async (req: Request, res: Response) => {
    const admin = res.locals.admin as Admin
    const name = String(req.params.name).toLowerCase()
    const userId = String(action === 'add' ? req.body?.userId ?? '' : req.params.userId)
    const email = `${name}@${cfg.mailDomain}`
    const stalwartGroup = (await listGroups()).find((g) => g.name.toLowerCase() === name)
    if (!stalwartGroup) return res.status(404).json({ error: `No shared account ${email}` })
    let { client, group } = await kcGroup(name)
    if (!group && action === 'add') group = { id: (await client.groups.create({ name })).id, name }
    if (!group?.id) return res.status(404).json({ error: `${email} has no members` })
    const user = await client.users.findOne({ id: userId })
    if (!user?.username) return res.status(404).json({ error: 'Person not found' })
    if (action === 'add' && !user.enabled) return res.status(400).json({ error: `${user.username} is suspended or deactivated` })
    const account = (await listAccounts()).find((a) => a.name.toLowerCase() === user.username!.toLowerCase())
    try {
      if (action === 'add') await client.users.addToGroup({ id: userId, groupId: group.id })
      else await client.users.delFromGroup({ id: userId, groupId: group.id })
      // Same change in Stalwart right away (removal is not reliably picked up from the login)
      if (account) await setGroupMember(account.id, stalwartGroup.id, action === 'add')
    } catch (e) {
      await audit(admin, `shared.member.${action}`, email, 'failed', `${user.username}: ${String(e)}`)
      throw e
    }
    await audit(admin, `shared.member.${action}`, email, 'ok', user.username)
    res.json({ ok: true })
  }
  if (action === 'add') shared.post('/mailboxes/:name/members', requireRole(...ADMINS), handler)
  else shared.delete('/mailboxes/:name/members/:userId', requireRole(...ADMINS), handler)
}

// Change the size of a shared account (same 90% rule as personal mailboxes)
const Quota = z.object({ quotaGB: z.number().min(1).max(200) })
shared.patch('/mailboxes/:name/quota', requireRole(...ADMINS), async (req, res) => {
  const admin = res.locals.admin as Admin
  const parsed = Quota.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'quotaGB must be between 1 and 200' })
  const name = String(req.params.name).toLowerCase()
  const email = `${name}@${cfg.mailDomain}`
  const g = (await listGroups()).find((x) => x.name.toLowerCase() === name)
  if (!g) return res.status(404).json({ error: `No shared account ${email}` })
  const newBytes = Math.round(parsed.data.quotaGB * GB)
  const used = g.usedDiskQuota ?? 0
  if (used >= newBytes * 0.9) {
    return res.status(400).json({ error: `${email} already uses ${(used / GB).toFixed(1)} GB. Choose a size that leaves it below 90% full.` })
  }
  try {
    await updateAccount(g.id, { quotas: { maxDiskQuota: newBytes } })
  } catch (e) {
    await audit(admin, 'shared.quota', email, 'failed', String(e))
    throw e
  }
  await audit(admin, 'shared.quota', email, 'ok', `${parsed.data.quotaGB} GB`)
  res.json({ ok: true })
})

const Edit = z.object({ description: z.string().trim().max(120) })

// Edit the description (the address itself can't be renamed: people and outside contacts use it)
shared.patch('/mailboxes/:name', requireRole(...ADMINS), async (req, res) => {
  const admin = res.locals.admin as Admin
  const parsed = Edit.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Description is too long' })
  const name = String(req.params.name).toLowerCase()
  const g = (await listGroups()).find((x) => x.name.toLowerCase() === name)
  if (!g) return res.status(404).json({ error: 'Shared account not found' })
  await updateAccount(g.id, { description: parsed.data.description || null })
  await audit(admin, 'shared.edit', `${name}@${cfg.mailDomain}`, 'ok', parsed.data.description)
  res.json({ ok: true })
})

// Export all mail of a shared account (.zip of .eml), super admin only. Same download as for staff.
shared.post('/mailboxes/:name/export', requireRole(ROLES.superAdmin), async (req, res) => {
  const admin = res.locals.admin as Admin
  const name = String(req.params.name).toLowerCase()
  const email = `${name}@${cfg.mailDomain}`
  const g = (await listGroups()).find((x) => x.name.toLowerCase() === name)
  if (!g) return res.status(404).json({ error: 'Shared account not found' })
  try {
    await folders(g.id) // check access now, so a missing permission shows as a clear message
  } catch (e) {
    console.error('shared.export failed:', e)
    await audit(admin, 'shared.export', email, 'failed', String(e))
    return res.status(502).json({ error: 'Could not access this shared mailbox for export right now. Check the server logs.' })
  }
  res.json({ url: createExportLink({ accountId: g.id, username: name, email, admin }) })
})

// Delete a shared account and ALL its mail (super admin only; export first if the mail is needed)
shared.delete('/mailboxes/:name', requireRole(ROLES.superAdmin), async (req, res) => {
  const admin = res.locals.admin as Admin
  const name = String(req.params.name).toLowerCase()
  const email = `${name}@${cfg.mailDomain}`
  const g = (await listGroups()).find((x) => x.name.toLowerCase() === name)
  if (!g) return res.status(404).json({ error: 'Shared account not found' })
  const { client, group } = await kcGroup(name)
  try {
    if (group?.id) {
      // take members out first, so nobody keeps a link to a deleted account
      const members = await client.groups.listMembers({ id: group.id, max: 1000 })
      const accounts = await listAccounts()
      for (const m of members) {
        const acc = accounts.find((a) => a.name.toLowerCase() === (m.username ?? '').toLowerCase())
        if (acc) await setGroupMember(acc.id, g.id, false).catch(() => {})
      }
    }
    await destroyAccount(g.id)
    if (group?.id) await client.groups.del({ id: group.id })
  } catch (e) {
    await audit(admin, 'shared.delete', email, 'failed', String(e))
    throw e
  }
  await audit(admin, 'shared.delete', email, 'ok')
  res.json({ ok: true })
})

// ---------- Team lists ----------

// lists.json: per group account, who may send. { "all-staff": { "everyone": true, "senders": [] } }
// (older files stored just an array of senders; that is read as everyone = false)
type SendRule = { everyone: boolean; senders: string[] }

async function readRules(): Promise<Record<string, SendRule>> {
  try {
    const raw = JSON.parse(await readFile(cfg.listsFile, 'utf8')) as Record<string, SendRule | string[]>
    return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? { everyone: false, senders: v } : v]))
  } catch {
    return {}
  }
}

async function saveRule(name: string, change: Partial<SendRule> | null) {
  const all = await readRules()
  if (change === null) delete all[name]
  else all[name] = { ...(all[name] ?? { everyone: false, senders: [] }), ...change }
  await writeFile(cfg.listsFile, JSON.stringify(all, null, 2))
  return all[name]
}

shared.get('/lists', requireRole(...VIEW), async (_req, res) => {
  const [lists, rules] = await Promise.all([listMailingLists(), readRules()])
  res.json(
    lists
      .map((l) => ({
        id: l.id,
        name: l.name,
        email: `${l.name}@${cfg.mailDomain}`,
        description: l.description ?? '',
        recipients: Object.keys(l.recipients ?? {}).sort(),
        everyone: rules[l.name]?.everyone ?? false,
        senders: (rules[l.name]?.senders ?? []).sort(),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  )
})

shared.post('/lists', requireRole(...ADMINS), async (req, res) => {
  const admin = res.locals.admin as Admin
  const parsed = New.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues.map((i) => i.message).join('; ') })
  const { name, description } = parsed.data
  const email = `${name}@${cfg.mailDomain}`
  if (await nameTaken(name)) return res.status(409).json({ error: `${email} is already used` })
  try {
    await createMailingList({ name, description })
  } catch (e) {
    await audit(admin, 'list.create', email, 'failed', String(e))
    throw e
  }
  await audit(admin, 'list.create', email, 'ok')
  res.status(201).json({ name, email })
})

// Replace the whole recipient list (the page sends the full list after each change)
shared.put('/lists/:id/recipients', requireRole(...ADMINS), async (req, res) => {
  const admin = res.locals.admin as Admin
  const parsed = Emails.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || `Send a list of valid @${cfg.mailDomain} email addresses` })
  const list = (await listMailingLists()).find((l) => l.id === String(req.params.id))
  if (!list) return res.status(404).json({ error: 'List not found' })
  const email = `${list.name}@${cfg.mailDomain}`
  try {
    await setListRecipients(list.id, parsed.data.emails)
  } catch (e) {
    await audit(admin, 'list.recipients', email, 'failed', String(e))
    throw e
  }
  await audit(admin, 'list.recipients', email, 'ok', `${parsed.data.emails.length} recipients`)
  res.json({ ok: true })
})

// Who may send to the list (besides admins and super admins, who always may)
shared.put('/lists/:id/senders', requireRole(...ADMINS), async (req, res) => {
  const admin = res.locals.admin as Admin
  const parsed = Emails.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || `Send a list of valid @${cfg.mailDomain} email addresses` })
  const list = (await listMailingLists()).find((l) => l.id === String(req.params.id))
  if (!list) return res.status(404).json({ error: 'List not found' })
  const rule = await saveRule(list.name, { senders: [...new Set(parsed.data.emails)] })
  await audit(admin, 'list.senders', `${list.name}@${cfg.mailDomain}`, 'ok', rule.senders.join(', ') || 'only admins')
  res.json({ ok: true })
})

// "Everyone in the company can send" on/off
shared.put('/lists/:id/everyone', requireRole(...ADMINS), async (req, res) => {
  const admin = res.locals.admin as Admin
  const parsed = z.object({ everyone: z.boolean() }).safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'everyone must be true or false' })
  const list = (await listMailingLists()).find((l) => l.id === String(req.params.id))
  if (!list) return res.status(404).json({ error: 'Group account not found' })
  await saveRule(list.name, { everyone: parsed.data.everyone })
  await audit(admin, 'list.everyone', `${list.name}@${cfg.mailDomain}`, 'ok', parsed.data.everyone ? 'everyone in the company' : 'admins + listed senders')
  res.json({ ok: true })
})

shared.patch('/lists/:id', requireRole(...ADMINS), async (req, res) => {
  const admin = res.locals.admin as Admin
  const parsed = Edit.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Description is too long' })
  const list = (await listMailingLists()).find((l) => l.id === String(req.params.id))
  if (!list) return res.status(404).json({ error: 'Group account not found' })
  await updateMailingList(list.id, { description: parsed.data.description || null })
  await audit(admin, 'list.edit', `${list.name}@${cfg.mailDomain}`, 'ok', parsed.data.description)
  res.json({ ok: true })
})

// Delete a group account (no mail is stored in it, only the address and its members)
shared.delete('/lists/:id', requireRole(...ADMINS), async (req, res) => {
  const admin = res.locals.admin as Admin
  const list = (await listMailingLists()).find((l) => l.id === String(req.params.id))
  if (!list) return res.status(404).json({ error: 'Group account not found' })
  const email = `${list.name}@${cfg.mailDomain}`
  try {
    await destroyMailingList(list.id)
  } catch (e) {
    await audit(admin, 'list.delete', email, 'failed', String(e))
    throw e
  }
  await saveRule(list.name, null)
  await audit(admin, 'list.delete', email, 'ok')
  res.json({ ok: true })
})
