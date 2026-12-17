import { Router, type Response } from 'express'
import { z } from 'zod'
import { audit } from '../audit.js'
import { EMAIL, isLocked, mask, recoveryOf, setRecoveryEmail, unlock } from '../security.js'
import { requireRole, type Admin } from '../auth.js'
import { cfg, ROLES } from '../config.js'
import { kc } from '../keycloak.js'
import { createUser, folders, listAccounts, listGroups, destroyAppPasswords, listAppPasswords, organisedMeetings, removeAllAppPasswords, setGroupMember, updateAccount, type StalwartAccount } from '../stalwart.js'
import { createExportLink } from './export.js'
import { DEFAULT_ZONE, isZone, readZones, setZone } from '../calendar/store.js'
import { tempPassword, usernameFrom } from '../util.js'

export const staff = Router()
const GB = 1024 * 1024 * 1024
const LEFT_PREFIX = 'left-' // a deactivated person's mailbox is renamed to left-<username>: kept, but the address no longer receives mail

const ADMINS = [ROLES.superAdmin, ROLES.admin]

// Who may manage whom: Staff (0) -> Helpdesk, Monitoring, Auditor (1) -> Admin (2) -> Super admin (3).
// You manage only people BELOW your level; a super admin may also manage another super admin
// (nobody is above them, e.g. a forgotten password). Nobody acts on their own account.
export function levelOf(roles: readonly string[]) {
  if (roles.includes(ROLES.superAdmin)) return 3
  if (roles.includes(ROLES.admin)) return 2
  if (roles.includes(ROLES.helpdesk) || roles.includes(ROLES.monitoring) || roles.includes(ROLES.auditor)) return 1
  return 0
}
const canManage = (actor: number, target: number) => actor > target || (actor === 3 && target === 3)

// Roles on the Staff page: one per person. You can give a role below your own level; a super admin can also give super admin.
//   Super admin, Admin <- super admin · Helpdesk, Monitoring, Auditor <- admin + super admin · Staff <- helpdesk and up
export const ROLE_CHOICES = ['staff', 'helpdesk', 'monitoring', 'auditor', 'admin', 'super-admin'] as const
export type RoleChoice = (typeof ROLE_CHOICES)[number]
const KC_ROLE: Record<Exclude<RoleChoice, 'staff'>, string> = {
  helpdesk: ROLES.helpdesk,
  monitoring: ROLES.monitoring,
  auditor: ROLES.auditor,
  admin: ROLES.admin,
  'super-admin': ROLES.superAdmin,
}
const ROLE_LEVEL: Record<RoleChoice, number> = { staff: 0, helpdesk: 1, monitoring: 1, auditor: 1, admin: 2, 'super-admin': 3 }
const ROLE_TEXT: Record<RoleChoice, string> = { staff: 'Staff', helpdesk: 'Helpdesk', monitoring: 'Monitoring', auditor: 'Auditor', admin: 'Admin', 'super-admin': 'Super admin' }
export const canGive = (actor: number, role: RoleChoice) => ROLE_LEVEL[role] < actor || (actor === 3 && role === 'super-admin')
export function roleOf(roles: readonly string[]): RoleChoice {
  if (roles.includes(ROLES.superAdmin)) return 'super-admin'
  if (roles.includes(ROLES.admin)) return 'admin'
  if (roles.includes(ROLES.helpdesk)) return 'helpdesk'
  if (roles.includes(ROLES.monitoring)) return 'monitoring'
  if (roles.includes(ROLES.auditor)) return 'auditor'
  return 'staff'
}

// Replace the person's mail-* realm roles with exactly one (none = Staff)
async function setRole(client: Awaited<ReturnType<typeof kc>>, userId: string, role: RoleChoice) {
  const mine = (await client.users.listRealmRoleMappings({ id: userId })).filter((r) => (Object.values(ROLES) as string[]).includes(r.name ?? ''))
  const want = role === 'staff' ? null : KC_ROLE[role]
  const drop = mine.filter((r) => r.name !== want)
  if (drop.length) await client.users.delRealmRoleMappings({ id: userId, roles: drop.map((r) => ({ id: r.id!, name: r.name! })) })
  if (want && !mine.some((r) => r.name === want)) {
    const r = await client.roles.findOneByName({ name: want })
    if (!r?.id) throw new Error(`The Keycloak role "${want}" does not exist in the realm.`)
    await client.users.addRealmRoleMappings({ id: userId, roles: [{ id: r.id, name: want }] })
  }
}
const HELPDESK_UP = [ROLES.superAdmin, ROLES.admin, ROLES.helpdesk]

type Status = 'active' | 'disabled' | 'left'

function mailboxOf(username: string, accounts: StalwartAccount[]) {
  const name = username.toLowerCase()
  const active = accounts.find((a) => a.name.toLowerCase() === name)
  const left = accounts.find((a) => a.name.toLowerCase() === LEFT_PREFIX + name)
  return { active, left }
}

// GET /admin-api/staff?search=sari  -> people from Keycloak, joined with their Stalwart mailbox
staff.get('/', requireRole(...HELPDESK_UP), async (req, res) => {
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : ''
  const client = await kc()
  const withRole = (name: string) => client.roles.findUsersWithRole({ name, max: 500 }).catch(() => [])
  const [users, accounts, supers, admins, helpdesk, monitoring, auditors] = await Promise.all([
    client.users.find({ max: 500, briefRepresentation: false, ...(search ? { search } : {}) }), // full: includes the recovery email
    listAccounts(),
    withRole(ROLES.superAdmin),
    withRole(ROLES.admin),
    withRole(ROLES.helpdesk),
    withRole(ROLES.monitoring),
    withRole(ROLES.auditor),
  ])
  const adminIds = new Set([...supers, ...admins].map((u) => u.id)) // admins may always send to group accounts
  const ids = (list: { id?: string }[]) => new Set(list.map((u) => u.id))
  const [superIds, adminOnlyIds, level1Ids] = [ids(supers), ids(admins), ids([...helpdesk, ...monitoring, ...auditors])]
  const me = res.locals.admin as Admin
  const myLevel = levelOf(me.roles)
  const levelOfId = (id?: string) => (superIds.has(id) ? 3 : adminOnlyIds.has(id) ? 2 : level1Ids.has(id) ? 1 : 0)
  const [helpIds, monIds, audIds] = [ids(helpdesk), ids(monitoring), ids(auditors)]
  const roleOfId = (id?: string): RoleChoice =>
    superIds.has(id) ? 'super-admin' : adminOnlyIds.has(id) ? 'admin' : helpIds.has(id) ? 'helpdesk' : monIds.has(id) ? 'monitoring' : audIds.has(id) ? 'auditor' : 'staff'
  const locked = await lockedIds(users.map((u) => u.id!).filter(Boolean))
  const zones = await readZones()

  res.json(
    users
      .filter((u) => u.username && !u.username.startsWith('service-account-'))
      // only people you may manage (below your level), plus yourself: higher roles stay hidden, details included
      .filter((u) => u.id === me.id || canManage(myLevel, levelOfId(u.id)))
      .map((u) => {
        const { active, left } = mailboxOf(u.username!, accounts)
        const box = active ?? left
        const status: Status = !active && left ? 'left' : u.enabled ? 'active' : 'disabled'
        return {
          id: u.id,
          username: u.username,
          email: u.email ?? `${u.username}@${cfg.mailDomain}`,
          firstName: u.firstName ?? '',
          lastName: u.lastName ?? '',
          enabled: u.enabled ?? false,
          status,
          isAdmin: adminIds.has(u.id),
          level: levelOfId(u.id), // 0 staff, 1 helpdesk/monitoring/auditor, 2 admin, 3 super admin
          role: roleOfId(u.id),
          locked: locked.has(u.id!), // too many wrong passwords: Keycloak blocks sign-in for a while
          recoveryEmail: recoveryOf(u),
          timeZone: isZone(zones[u.id!]) ? zones[u.id!] : DEFAULT_ZONE, // calendar time zone
          createdAt: u.createdTimestamp ?? null,
          mailbox: box ? { id: box.id, quotaBytes: box.quotas?.maxDiskQuota ?? null, usedBytes: box.usedDiskQuota ?? 0 } : null,
        }
      })
      .sort((a, b) => a.username!.localeCompare(b.username!)),
  )
})

// Who is locked out right now (Keycloak brute force detection), 20 at a time, remembered for 30 seconds
let lockCache: { at: number; ids: Set<string> } | null = null
async function lockedIds(ids: string[]) {
  if (lockCache && Date.now() - lockCache.at < 30_000) return lockCache.ids
  const out = new Set<string>()
  for (let i = 0; i < ids.length; i += 20) {
    const part = ids.slice(i, i + 20)
    const res = await Promise.all(part.map((id) => isLocked(id).catch(() => false)))
    part.forEach((id, k) => res[k] && out.add(id))
  }
  lockCache = { at: Date.now(), ids: out }
  return out
}

const CreateStaff = z.object({
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().max(60).default(''),
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]+([._-][a-z0-9]+)*$/, 'Use letters, numbers, dots or dashes')
    .max(64)
    .optional(),
  quotaGB: z.number().min(0.5).max(100).default(cfg.defaultQuotaGB),
  role: z.enum(ROLE_CHOICES).default('staff'),
  timeZone: z.string().default(DEFAULT_ZONE).refine(isZone, 'Unknown time zone'),
})

// POST /admin-api/staff  -> Keycloak user (temporary password) + Stalwart mailbox with quota.
// If the mailbox fails, the Keycloak user is removed again, so nothing is left half-created.
staff.post('/', requireRole(...ADMINS), async (req, res) => {
  const admin = res.locals.admin as Admin
  const parsed = CreateStaff.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues.map((i) => i.message).join('; ') })
  const input = parsed.data
  if (!canGive(levelOf(admin.roles), input.role)) return res.status(403).json({ error: `You can't give the ${ROLE_TEXT[input.role]} role.` })
  const username = input.username || usernameFrom(input.firstName, input.lastName)
  if (!username) return res.status(400).json({ error: 'Could not make a username from that name' })
  if (username.startsWith(LEFT_PREFIX)) return res.status(400).json({ error: `Usernames cannot start with "${LEFT_PREFIX}"` })
  const email = `${username}@${cfg.mailDomain}`

  const client = await kc()
  if ((await client.users.find({ username, exact: true })).length > 0) return res.status(409).json({ error: `${username} already exists in Keycloak` })
  const { active, left } = mailboxOf(username, await listAccounts())
  if (active || left) return res.status(409).json({ error: `${username} already has a mailbox${left ? ' (from a former employee)' : ''}` })

  const password = tempPassword()
  let keycloakId: string | undefined
  try {
    const created = await client.users.create({
      username,
      email,
      firstName: input.firstName,
      lastName: input.lastName,
      enabled: true,
      emailVerified: true,
      requiredActions: ['UPDATE_PASSWORD'],
      credentials: [{ type: 'password', value: password, temporary: true }],
    })
    keycloakId = created.id
    if (input.role !== 'staff') await setRole(client, created.id, input.role)
    if (input.timeZone !== DEFAULT_ZONE) await setZone(created.id, input.timeZone)
    await createUser({ name: username, description: `${input.firstName} ${input.lastName}`.trim(), quotaBytes: Math.round(input.quotaGB * GB) })
  } catch (e) {
    if (keycloakId) await client.users.del({ id: keycloakId }).catch(() => {}) // undo step 1
    await audit(admin, 'staff.create', email, 'failed', String(e))
    throw e
  }

  await audit(admin, 'staff.create', email, 'ok', `quota ${input.quotaGB} GB, role ${ROLE_TEXT[input.role]}, time zone ${input.timeZone}`)
  res.status(201).json({ username, email, temporaryPassword: password })
})

// ---------- Actions on one person ----------

// Loads the target and applies the safety rules:
// nobody acts on their own account, and only a super admin may act on another admin.
async function loadTarget(rawId: string | string[], res: Response) {
  const id = Array.isArray(rawId) ? rawId[0] : rawId
  const admin = res.locals.admin as Admin
  const client = await kc()
  const user = await client.users.findOne({ id })
  if (!user?.username) {
    res.status(404).json({ error: 'Person not found' })
    return null
  }
  const email = user.email ?? `${user.username}@${cfg.mailDomain}`
  if (user.id === admin.id || email.toLowerCase() === admin.email.toLowerCase()) {
    res.status(400).json({ error: "You can't do this to your own account." })
    return null
  }
  const roles = (await client.users.listRealmRoleMappings({ id })).map((r) => r.name ?? '')
  if (!canManage(levelOf(admin.roles), levelOf(roles))) {
    res.status(403).json({ error: "You can't change this account: it has the same or a higher role than yours." })
    return null
  }
  return { client, user, email, username: user.username, admin }
}

// PUT /:id/role { role } -> one role; signed out everywhere so it takes effect at once
staff.put('/:id/role', requireRole(...HELPDESK_UP), async (req, res) => {
  const body = z.object({ role: z.enum(ROLE_CHOICES) }).safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: 'Choose a role.' })
  const t = await loadTarget(req.params.id, res)
  if (!t) return
  const role = body.data.role
  if (!canGive(levelOf(t.admin.roles), role)) return res.status(403).json({ error: `You can't give the ${ROLE_TEXT[role]} role.` })
  const before = roleOf((await t.client.users.listRealmRoleMappings({ id: t.user.id! })).map((r) => r.name ?? ''))
  if (before === role) return res.json({ role })
  try {
    await setRole(t.client, t.user.id!, role)
    await t.client.users.logout({ id: t.user.id! })
  } catch (e) {
    await audit(t.admin, 'staff.role', t.email, 'failed', `${ROLE_TEXT[before]} → ${ROLE_TEXT[role]}: ${String(e)}`)
    throw e
  }
  await audit(t.admin, 'staff.role', t.email, 'ok', `${ROLE_TEXT[before]} → ${ROLE_TEXT[role]} (signed out to apply)`)
  res.json({ role })
})

// POST /:id/reset-password -> new temporary password, must be changed, signed out everywhere
staff.post('/:id/reset-password', requireRole(...HELPDESK_UP), async (req, res) => {
  const t = await loadTarget(req.params.id, res)
  if (!t) return
  const password = tempPassword()
  try {
    await t.client.users.resetPassword({ id: t.user.id!, credential: { type: 'password', value: password, temporary: true } })
    await t.client.users.logout({ id: t.user.id! })
    await unlock(t.user.id!).catch(() => {}) // a new password also clears a sign-in lock
    lockCache = null
  } catch (e) {
    await audit(t.admin, 'staff.resetPassword', t.email, 'failed', String(e))
    throw e
  }
  await audit(t.admin, 'staff.resetPassword', t.email, 'ok')
  res.json({ username: t.username, email: t.email, temporaryPassword: password })
})

// Clear a sign-in lock (too many wrong passwords) so the person can try again right away
staff.post('/:id/unlock', requireRole(...HELPDESK_UP), async (req, res) => {
  const t = await loadTarget(req.params.id, res)
  if (!t) return
  await unlock(t.user.id!)
  lockCache = null
  await audit(t.admin, 'staff.unlock', t.email, 'ok', 'Cleared the sign-in lock (too many wrong passwords)')
  res.json({ ok: true })
})

// App passwords of a person (phones, Outlook): see them, or remove them all (lost phone)
staff.get('/:id/app-passwords', requireRole(...HELPDESK_UP), async (req, res) => {
  const t = await loadTarget(req.params.id, res)
  if (!t) return
  const { active } = mailboxOf(t.username, await listAccounts())
  res.json({ list: active ? await listAppPasswords(active.id) : [] })
})

staff.delete('/:id/app-passwords', requireRole(...HELPDESK_UP), async (req, res) => {
  const t = await loadTarget(req.params.id, res)
  if (!t) return
  const { active } = mailboxOf(t.username, await listAccounts())
  if (!active) return res.json({ removed: 0 })
  try {
    const removed = await removeAllAppPasswords(active.id)
    await audit(t.admin, 'staff.appPasswords.remove', t.email, 'ok', `Removed all app passwords (${removed})`)
    res.json({ removed })
  } catch (e) {
    await audit(t.admin, 'staff.appPasswords.remove', t.email, 'failed', String(e))
    throw e
  }
})

staff.delete('/:id/app-passwords/:appId', requireRole(...HELPDESK_UP), async (req, res) => {
  const t = await loadTarget(req.params.id, res)
  if (!t) return
  const { active } = mailboxOf(t.username, await listAccounts())
  const found = active ? (await listAppPasswords(active.id)).find((p) => p.id === req.params.appId) : undefined
  if (!active || !found) return res.status(404).json({ error: 'That app password is already gone.' })
  await destroyAppPasswords(active.id, [found.id])
  await audit(t.admin, 'staff.appPassword.remove', t.email, 'ok', `Removed app password "${found.description}"`)
  res.json({ ok: true })
})

// Suspend / deactivate: Keycloak can't stop app passwords, so they are removed too. Never blocks the action itself.
async function dropAppPasswords(username: string) {
  try {
    const { active } = mailboxOf(username, await listAccounts())
    if (!active) return ''
    const n = await removeAllAppPasswords(active.id)
    return n ? `; ${n} app password${n === 1 ? '' : 's'} removed` : ''
  } catch (e) {
    return `; app passwords NOT removed: ${e instanceof Error ? e.message : String(e)}`
  }
}

// Deactivate: remove the person from all shared mailboxes / team groups (Keycloak + Stalwart) so a future
// reactivation does not silently restore old team access. Never blocks the deactivation itself.
async function dropSharedGroups(client: Awaited<ReturnType<typeof kc>>, userId: string, accountId?: string) {
  try {
    const groups = await client.users.listGroups({ id: userId, max: 500 })
    if (!groups.length) return ''
    const stalwartGroups = accountId ? await listGroups() : []
    let removed = 0
    for (const g of groups) {
      if (!g.id) continue
      await client.users.delFromGroup({ id: userId, groupId: g.id })
      if (accountId && g.name) {
        const sg = stalwartGroups.find((x) => x.name.toLowerCase() === g.name!.toLowerCase())
        if (sg) await setGroupMember(accountId, sg.id, false).catch(() => {})
      }
      removed++
    }
    return removed ? `; removed from ${removed} shared mailbox${removed === 1 ? '' : 'es'}` : ''
  } catch (e) {
    return `; shared mailbox groups NOT removed: ${e instanceof Error ? e.message : String(e)}`
  }
}

// Set or remove someone's recovery email (personal address for "Forgot password")
staff.put('/:id/recovery-email', requireRole(...ADMINS), async (req, res) => {
  const body = z.object({ email: z.string().trim().toLowerCase().max(200).nullable() }).safeParse(req.body)
  if (!body.success || (body.data.email && !EMAIL.test(body.data.email))) return res.status(400).json({ error: 'Type a valid email address.' })
  if (!cfg.allowInternalRecovery && body.data.email?.endsWith(`@${cfg.mailDomain}`)) return res.status(400).json({ error: `Use a personal address, not a @${cfg.mailDomain} one.` })
  const t = await loadTarget(req.params.id, res)
  if (!t) return
  try {
    await setRecoveryEmail(t.user.id!, body.data.email)
  } catch (e) {
    console.error('staff.recoveryEmail failed:', e)
    await audit(t.admin, 'staff.recoveryEmail', t.email, 'failed', String(e))
    return res.status(500).json({ error: 'Could not update the recovery email right now. Please try again.' })
  }
  await audit(t.admin, 'staff.recoveryEmail', t.email, 'ok', body.data.email ? `Set the recovery email to ${mask(body.data.email)}` : 'Removed the recovery email')
  res.json({ ok: true })
})

// POST /:id/disable and /:id/enable -> block or allow sign-in (mail keeps arriving)
for (const action of ['disable', 'enable'] as const) {
  staff.post(`/:id/${action}`, requireRole(...ADMINS), async (req, res) => {
    const t = await loadTarget(req.params.id, res)
    if (!t) return
    try {
      await t.client.users.update({ id: t.user.id! }, { enabled: action === 'enable' })
      if (action === 'disable') await t.client.users.logout({ id: t.user.id! })
    } catch (e) {
      await audit(t.admin, `staff.${action}`, t.email, 'failed', String(e))
      throw e
    }
    const extra = action === 'disable' ? await dropAppPasswords(t.username) : ''
    await audit(t.admin, `staff.${action}`, t.email, 'ok', extra.replace(/^; /, ''))
    res.json({ ok: true })
  })
}

// PATCH /:id/quota { quotaGB } -> new mailbox size
const Quota = z.object({ quotaGB: z.number().min(0.5).max(100) })
staff.patch('/:id/quota', requireRole(...ADMINS), async (req, res) => {
  const parsed = Quota.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'quotaGB must be between 0.5 and 100' })
  const t = await loadTarget(req.params.id, res)
  if (!t) return
  const { active } = mailboxOf(t.username, await listAccounts())
  const box = active
  if (!box) return res.status(409).json({ error: `${t.username} is deactivated or has no mailbox, so the size can't be changed` })
  if (!t.user.enabled) return res.status(409).json({ error: `${t.username} is suspended, so the size can't be changed` })
  const newBytes = Math.round(parsed.data.quotaGB * GB)
  const used = box.usedDiskQuota ?? 0
  // The new size must leave the mailbox below 90% full (same as the red bar in Admin › Staff)
  if (used >= newBytes * 0.9) {
    const usedGB = (used / GB).toFixed(1)
    return res.status(400).json({ error: `This mailbox already uses ${usedGB} GB. Choose a size that leaves it below 90% full (at least ${Math.ceil(used / 0.9 / GB * 10) / 10} GB).` })
  }
  try {
    await updateAccount(box.id, { quotas: { maxDiskQuota: Math.round(parsed.data.quotaGB * GB) } })
  } catch (e) {
    await audit(t.admin, 'staff.quota', t.email, 'failed', String(e))
    throw e
  }
  await audit(t.admin, 'staff.quota', t.email, 'ok', `${parsed.data.quotaGB} GB`)
  res.json({ ok: true })
})

// PUT /:id/time-zone { timeZone } -> the person's calendar time zone
staff.put('/:id/time-zone', requireRole(...ADMINS), async (req, res) => {
  const zone = (req.body ?? {}).timeZone
  if (!isZone(zone)) return res.status(400).json({ error: 'Unknown time zone.' })
  const t = await loadTarget(req.params.id, res)
  if (!t) return
  await setZone(t.user.id!, zone)
  await audit(t.admin, 'staff.timeZone', t.email, 'ok', `Calendar time zone ${zone}`)
  res.json({ ok: true })
})

// GET /:id/organised-meetings -> upcoming meetings this person organises (warning before Deactivate:
// after it nobody can change or cancel them, and guests get no updates)
staff.get('/:id/organised-meetings', requireRole(...ADMINS), async (req, res) => {
  const t = await loadTarget(req.params.id, res)
  if (!t) return
  const { active } = mailboxOf(t.username, await listAccounts())
  if (!active) return res.json({ count: 0, items: [] })
  try {
    const items = await organisedMeetings(active.id, t.email)
    res.json({ count: items.length, items: items.slice(0, 10) })
  } catch (e) {
    res.json({ count: 0, items: [], error: e instanceof Error ? e.message : String(e) })
  }
})

// POST /:id/leaver ("Deactivate") -> sign-in disabled + signed out; mailbox kept (renamed), so new mail to the address is rejected
staff.post('/:id/leaver', requireRole(...ADMINS), async (req, res) => {
  const t = await loadTarget(req.params.id, res)
  if (!t) return
  const { active, left } = mailboxOf(t.username, await listAccounts())
  if (left && !active) return res.status(409).json({ error: `${t.username} is already deactivated` })
  let extra = ''
  try {
    await t.client.users.update({ id: t.user.id! }, { enabled: false })
    await t.client.users.logout({ id: t.user.id! })
    extra = await dropAppPasswords(t.username) // before the rename (it looks the mailbox up by username)
    extra += await dropSharedGroups(t.client, t.user.id!, active?.id)
    if (active) await updateAccount(active.id, { name: LEFT_PREFIX + t.username })
  } catch (e) {
    await audit(t.admin, 'staff.leaver', t.email, 'failed', String(e))
    throw e
  }
  await audit(t.admin, 'staff.leaver', t.email, 'ok', (active ? `mailbox kept as ${LEFT_PREFIX}${t.username}` : 'no mailbox') + extra)
  res.json({ ok: true })
})

// POST /:id/reactivate -> deactivated person back: mailbox renamed back, sign-in on, new temporary password.
// Mail sent to them while deactivated was rejected, so it is not in the mailbox.
staff.post('/:id/reactivate', requireRole(...ADMINS), async (req, res) => {
  const t = await loadTarget(req.params.id, res)
  if (!t) return
  const { active, left } = mailboxOf(t.username, await listAccounts())
  if (!left) return res.status(409).json({ error: `${t.username} is not deactivated` })
  if (active) return res.status(409).json({ error: `The address ${t.email} is already used by another mailbox` })
  const password = tempPassword()
  await updateAccount(left.id, { name: t.username })
  try {
    await t.client.users.update({ id: t.user.id! }, { enabled: true })
    await t.client.users.resetPassword({ id: t.user.id!, credential: { type: 'password', value: password, temporary: true } })
  } catch (e) {
    await updateAccount(left.id, { name: LEFT_PREFIX + t.username }).catch(() => {}) // undo the rename
    await t.client.users.update({ id: t.user.id! }, { enabled: false }).catch(() => {})
    await audit(t.admin, 'staff.reactivate', t.email, 'failed', String(e))
    throw e
  }
  await audit(t.admin, 'staff.reactivate', t.email, 'ok')
  res.json({ username: t.username, email: t.email, temporaryPassword: password })
})

// POST /:id/export -> one-time download link for a deactivated person's mailbox (super admin only)
staff.post('/:id/export', requireRole(ROLES.superAdmin), async (req, res) => {
  const t = await loadTarget(req.params.id, res)
  if (!t) return
  const { active, left } = mailboxOf(t.username, await listAccounts())
  if (!left || active) return res.status(409).json({ error: 'Only the mailbox of a deactivated person can be exported' })
  try {
    await folders(left.id) // check access now, so a missing permission shows as a clear message
  } catch (e) {
    console.error('staff.export failed:', e)
    await audit(t.admin, 'staff.export', t.email, 'failed', String(e))
    return res.status(502).json({ error: 'Could not access this mailbox for export right now. Check the server logs.' })
  }
  res.json({ url: createExportLink({ accountId: left.id, username: t.username, email: t.email, admin: t.admin }) })
})
