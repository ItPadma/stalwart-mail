import { Router } from 'express'
import { z } from 'zod'
import { audit } from '../audit.js'
import { requireRole, type Admin } from '../auth.js'
import { cfg, ROLES } from '../config.js'
import { kc } from '../keycloak.js'
import { createUser, listAccounts } from '../stalwart.js'
import { tempPassword, usernameFrom } from '../util.js'

export const staff = Router()
const GB = 1024 * 1024 * 1024

// GET /admin-api/staff?search=sari  -> people from Keycloak, joined with their Stalwart mailbox
staff.get('/', requireRole(ROLES.superAdmin, ROLES.admin, ROLES.helpdesk), async (req, res) => {
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : ''
  const client = await kc()
  const [users, accounts] = await Promise.all([client.users.find({ max: 500, ...(search ? { search } : {}) }), listAccounts()])
  const byName = new Map(accounts.map((a) => [a.name.toLowerCase(), a]))

  res.json(
    users
      .filter((u) => u.username && !u.username.startsWith('service-account-'))
      .map((u) => {
        const box = byName.get(u.username!.toLowerCase())
        return {
          id: u.id,
          username: u.username,
          email: u.email ?? `${u.username}@${cfg.mailDomain}`,
          firstName: u.firstName ?? '',
          lastName: u.lastName ?? '',
          enabled: u.enabled ?? false,
          createdAt: u.createdTimestamp ?? null,
          mailbox: box
            ? { id: box.id, quotaBytes: box.quotas?.maxDiskQuota ?? null, usedBytes: box.usedDiskQuota ?? 0 }
            : null,
        }
      })
      .sort((a, b) => a.username!.localeCompare(b.username!)),
  )
})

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
})

// POST /admin-api/staff  -> Keycloak user (temporary password) + Stalwart mailbox with quota.
// If the mailbox fails, the Keycloak user is removed again, so nothing is left half-created.
staff.post('/', requireRole(ROLES.superAdmin, ROLES.admin), async (req, res) => {
  const admin = res.locals.admin as Admin
  const parsed = CreateStaff.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues.map((i) => i.message).join('; ') })
  const input = parsed.data
  const username = input.username || usernameFrom(input.firstName, input.lastName)
  if (!username) return res.status(400).json({ error: 'Could not make a username from that name' })
  const email = `${username}@${cfg.mailDomain}`

  const client = await kc()
  if ((await client.users.find({ username, exact: true })).length > 0) return res.status(409).json({ error: `${username} already exists in Keycloak` })
  if ((await listAccounts()).some((a) => a.name.toLowerCase() === username)) return res.status(409).json({ error: `${username} already has a mailbox` })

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
    await createUser({ name: username, description: `${input.firstName} ${input.lastName}`.trim(), quotaBytes: Math.round(input.quotaGB * GB) })
  } catch (e) {
    if (keycloakId) await client.users.del({ id: keycloakId }).catch(() => {}) // undo step 1
    await audit(admin, 'staff.create', email, 'failed', String(e))
    throw e
  }

  await audit(admin, 'staff.create', email, 'ok', `quota ${input.quotaGB} GB`)
  res.status(201).json({ username, email, temporaryPassword: password })
})

