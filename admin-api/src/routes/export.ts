import { randomBytes } from 'node:crypto'
import type { Request, Response } from 'express'
import { audit } from '../audit.js'
import type { Admin } from '../auth.js'
import { cfg } from '../config.js'
import { emailPage, folders, rawMessage } from '../stalwart.js'
import { ZipWriter } from '../zip.js'

// Export of a deactivated person's mailbox as a .zip of .eml files.
// Step 1 (logged-in super admin): POST /staff/:id/export -> one-time link, valid 60 seconds.
// Step 2 (browser download):      GET /admin-api/export/:token -> the zip streams straight to disk.
// A link is used because a normal browser download can't send our login token.

type Ticket = { accountId: string; username: string; email: string; admin: Admin; expires: number }
const tickets = new Map<string, Ticket>()

export function createExportLink(t: Omit<Ticket, 'expires'>) {
  for (const [k, v] of tickets) if (v.expires < Date.now()) tickets.delete(k)
  const token = randomBytes(24).toString('base64url')
  tickets.set(token, { ...t, expires: Date.now() + 60_000 })
  return `/admin-api/export/${token}`
}

const clean = (s: string) =>
  s.replace(/[\u0000-\u001f<>:"/\\|?*]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 80) || 'no subject'

// "2026-12-01 1430" in the office time zone (file names sort by date)
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: cfg.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const stamp = (iso: string) => {
  const p = Object.fromEntries(fmt.formatToParts(new Date(iso)).map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day} ${p.hour}${p.minute}`
}

export async function downloadExport(req: Request, res: Response) {
  const token = String(req.params.token)
  const t = tickets.get(token)
  tickets.delete(token) // one use only
  if (!t || t.expires < Date.now()) return res.status(410).type('text').send('This export link has expired. Start the export again from Admin › Staff.')

  // Read the folder list first, so a missing permission gives a clear error instead of a broken zip
  let folderList
  try {
    folderList = await folders(t.accountId)
  } catch (e) {
    await audit(t.admin, 'staff.export', t.email, 'failed', String(e))
    return res.status(502).type('text').send(e instanceof Error ? e.message : String(e))
  }
  const pathOf = new Map(folderList.map((f) => [f.id, f.path]))

  const day = new Date().toISOString().slice(0, 10)
  res.setHeader('Content-Type', 'application/zip')
  res.setHeader('Content-Disposition', `attachment; filename="${t.username}-mailbox-${day}.zip"`)
  res.setHeader('Cache-Control', 'no-store')

  let stopped = false
  res.on('close', () => (stopped = true))
  const zip = new ZipWriter(res)
  const used = new Set<string>()
  let count = 0
  await audit(t.admin, 'staff.export', t.email, 'ok', 'started')

  try {
    for (let position = 0; !stopped; ) {
      const page = await emailPage(t.accountId, position)
      if (page.length === 0) break
      position += page.length
      for (const m of page) {
        if (stopped) break
        const folder = pathOf.get(Object.keys(m.mailboxIds)[0]) ?? 'Other'
        const base = `${folder.split('/').map(clean).join('/')}/${stamp(m.receivedAt)} - ${clean(m.subject ?? '')}`
        let name = `${base}.eml`
        for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base} (${i}).eml`
        used.add(name.toLowerCase())
        await zip.add(name, await rawMessage(t.accountId, m.blobId), new Date(m.receivedAt))
        count++
      }
    }
    if (stopped) throw new Error('download cancelled')
    await zip.finish()
    res.end()
    await audit(t.admin, 'staff.export', t.email, 'ok', `finished: ${count} emails`)
  } catch (e) {
    await audit(t.admin, 'staff.export', t.email, 'failed', `after ${count} emails: ${String(e)}`)
    res.destroy() // the browser shows the download as failed, not as a broken zip
  }
}
