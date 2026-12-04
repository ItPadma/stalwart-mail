import { Router, type Request, type Response } from 'express'
import { audit } from '../audit.js'
import { requireRole, type Admin } from '../auth.js'
import { ROLES } from '../config.js'
import { textPreview } from '../mime.js'
import { get, inspect, list, markReleased, remove } from '../quarantine.js'
import { accountForAddress, badExtensions, importToInbox, listMailingLists, submitAs } from '../stalwart.js'
import { cfg } from '../config.js'

// Admin › Quarantine
//   helpdesk: sees the list (summary only)
//   admin / super admin: + plain-text preview, release (with "I understand"), delete
export const quarantine = Router()
const ADMINS = [ROLES.superAdmin, ROLES.admin]
const VIEW = [ROLES.superAdmin, ROLES.admin, ROLES.helpdesk]

quarantine.get('/', requireRole(...VIEW), async (_req, res) => {
  res.json(await list())
})

quarantine.get('/count', requireRole(...VIEW), async (_req, res) => {
  res.json({ count: (await list()).length })
})

// Plain text only: links are shown as text, nothing can run, attachments are never offered
quarantine.get('/:id/preview', requireRole(...ADMINS), async (req, res) => {
  const item = await get(String(req.params.id))
  if (!item) return res.status(404).json({ error: 'Not found (maybe already released or deleted)' })
  await audit(res.locals.admin as Admin, 'quarantine.preview', item.held.to.join(', '), 'ok', item.held.id)
  res.json({ text: textPreview(item.raw.toString('utf8')) })
})

quarantine.post('/:id/release', requireRole(...ADMINS), async (req, res) => {
  const admin = res.locals.admin as Admin
  if (req.body?.understood !== true) return res.status(400).json({ error: 'Please confirm that you understand the consequences.' })
  const item = await get(String(req.params.id))
  if (!item) return res.status(404).json({ error: 'Not found (maybe already released or deleted)' })
  const { held, raw } = item
  const target = held.to.join(', ')
  if (!held.releasable) return res.status(400).json({ error: 'This email contains a virus. It can only be deleted.' })

  try {
    if (held.direction === 'outgoing' && held.sender) {
      // Send it as the original sender, to all original recipients
      const account = await accountForAddress(held.sender)
      if (!account) throw new Error(`Sender ${held.sender} no longer has a mailbox`)
      await submitAs(account, markReleased(raw, held.id), held.mailFrom || held.sender, held.to)
    } else {
      // Put it in each local recipient's Inbox (group accounts: each member)
      const lists = await listMailingLists()
      const targets = new Set<string>()
      for (const address of held.to) {
        const list = lists.find((l) => `${l.name}@${cfg.mailDomain}`.toLowerCase() === address.toLowerCase())
        for (const a of list ? Object.keys(list.recipients ?? {}) : [address]) targets.add(a.toLowerCase())
      }
      let delivered = 0
      for (const address of targets) {
        const account = await accountForAddress(address)
        if (!account) continue // outside address in a group account: not ours to deliver
        await importToInbox(account, raw, held.at)
        delivered++
      }
      if (!delivered) throw new Error('None of the recipients has a mailbox here any more')
    }
  } catch (e) {
    await audit(admin, 'quarantine.release', target, 'failed', `${held.id}: ${String(e)}`)
    throw e
  }
  await remove(held.id)
  await audit(admin, 'quarantine.release', target, 'ok', `${held.id} from ${held.mailFrom}: ${held.reasons.map((r) => r.detail).join('; ')}`)
  res.json({ ok: true })
})

quarantine.delete('/:id', requireRole(...ADMINS), async (req, res) => {
  const admin = res.locals.admin as Admin
  const item = await get(String(req.params.id))
  if (!item) return res.status(404).json({ error: 'Not found (maybe already released or deleted)' })
  await remove(item.held.id)
  await audit(admin, 'quarantine.delete', item.held.to.join(', '), 'ok', `${item.held.id} from ${item.held.mailFrom}`)
  res.json({ ok: true })
})

// ---------- For the web app (any signed-in staff member) ----------

// Scan one file when it is attached in Compose (body = the file itself)
export async function scanUpload(req: Request, res: Response) {
  const name = decodeURIComponent(String(req.headers['x-file-name'] ?? 'file'))
  const data = req.body as Buffer
  if (!Buffer.isBuffer(data)) return res.status(400).json({ error: 'No file' })
  const v = await inspect(data, name)
  if (v.virus) {
    await audit(res.locals.admin as Admin, 'scan.upload.virus', name, 'ok', v.virus)
    return res.json({ result: 'virus', message: `${name} contains a virus and was removed.` })
  }
  if (v.held) return res.json({ result: 'held', message: v.reasons.map((r) => r.detail).join('; ') })
  res.json({ result: 'clean' })
}

// The list of file types that are held (so Compose can warn about forwarded attachments too)
export async function heldTypes(_req: Request, res: Response) {
  res.json({ extensions: [...(await badExtensions())].sort() })
}
