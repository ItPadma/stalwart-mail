import { readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Router } from 'express'
import { z } from 'zod'
import { audit } from '../audit.js'
import { requireRole, type Admin } from '../auth.js'
import { cfg, ROLES } from '../config.js'

// Editable Terms & Conditions:
//   GET /admin-api/public/terms  -> { title, content, updatedAt } (no login required, shown from login page)
//   PUT /admin-api/terms         -> Super Admin edits live, stored in /data/terms.json (backed up automatically)

export type TermsDoc = { title: string; content: string; updatedAt: string | null }

const termsPath = () => join(dirname(cfg.auditFile), 'terms.json')

const DEFAULT_TITLE = 'Terms & Conditions'
const DEFAULT_CONTENT = `1. Ownership & Purpose
All corporate email accounts, shared mailboxes, calendars, archives, and video meeting services are company property provided for authorized business communication.

2. Account Security & Passwords
• Never share your sign-in password or any App Password with anyone.
• Change your temporary password on first sign-in and keep a personal recovery email in Settings › Account security.
• Report lost or stolen devices immediately and revoke App Passwords right away.

3. Acceptable Use
Do not use company email or video meetings to send spam, phishing, unlawful or harassing content, or to bypass antivirus scanning, attachment quarantine, or access controls.

4. Antivirus Scanning & Quarantine
All incoming and outgoing emails and attachments are automatically scanned by antivirus and attachment rules. Risky attachments (such as macro-enabled .xlsm files) may be held in Quarantine for IT review.

5. Video Meetings
Use Lobby Mode (waiting room approval) and/or a Room Password for confidential or external meetings. Do not record meetings without participants' consent.

6. Archiving, Backups & Audit Logging
Company emails are automatically archived and backed up for business continuity and compliance. Administrative actions are recorded in the system audit log.

7. Suspension & Offboarding
Upon leaving the company or in the event of a security incident, sign-in access, App Passwords, and shared mailbox memberships are revoked immediately. Existing company emails are preserved in an archived mailbox for business handover.

By signing in and using this service, you acknowledge and agree to follow these terms.`

const Body = z.object({
  title: z.string().trim().min(1, 'Title is required').max(120, 'Title is too long'),
  content: z.string().trim().min(1, 'Content is required').max(40_000, 'Content is too long'),
})

async function readTerms(): Promise<TermsDoc> {
  try {
    const raw = JSON.parse(await readFile(termsPath(), 'utf8')) as Partial<TermsDoc>
    if (typeof raw.title === 'string' && typeof raw.content === 'string') {
      return { title: raw.title, content: raw.content, updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null }
    }
  } catch {
    /* file not saved yet: use default */
  }
  return { title: DEFAULT_TITLE, content: DEFAULT_CONTENT, updatedAt: null }
}

export const publicTerms = Router()
publicTerms.get('/terms', async (_req, res) => {
  res.json(await readTerms())
})

export const adminTerms = Router()
adminTerms.put('/', requireRole(ROLES.superAdmin), async (req, res) => {
  const admin = res.locals.admin as Admin
  const parsed = Body.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid terms content' })
  const doc: TermsDoc = { title: parsed.data.title, content: parsed.data.content, updatedAt: new Date().toISOString() }
  const target = termsPath()
  const tmp = `${target}.tmp`
  await writeFile(tmp, JSON.stringify(doc, null, 2), 'utf8')
  await rename(tmp, target)
  await audit(admin, 'terms.update', 'Terms & Conditions', 'ok', `Updated "${doc.title}" (${doc.content.length} chars)`)
  res.json(doc)
})
