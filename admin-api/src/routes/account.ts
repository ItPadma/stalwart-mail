import { Router } from 'express'
import { z } from 'zod'
import { audit } from '../audit.js'
import type { Admin } from '../auth.js'
import { cfg } from '../config.js'
import { createAppPassword, destroyAppPasswords, listAppPasswords, MAX_APP_PASSWORDS, userAccountId } from '../stalwart.js'
import { isZone, setZone, zoneOf } from '../calendar/store.js'
import { allow, checkCode, dropCode, EMAIL, mask, newCode, recoveryOf, sendSystemMail, setRecoveryEmail, userById } from '../security.js'

// Settings › Account security, for every signed-in person (their own account only):
//   GET    /account/security                -> recovery email
//   POST   /account/recovery-email { email } -> 6-digit code sent to that address
//   POST   /account/recovery-email/verify { code } -> saved
//   DELETE /account/recovery-email          -> removed
//   GET    /account/app-passwords           -> list + setup info (server, ports, username)
//   POST   /account/app-passwords { name }  -> new app password, the secret is shown once
//   DELETE /account/app-passwords/:id       -> removed
//   GET    /account/settings                -> { timeZone } (calendar)
//   PUT    /account/time-zone { timeZone }  -> my calendar time zone
export const account = Router()
const me = (res: { locals: Record<string, unknown> }) => res.locals.admin as Admin

account.get('/security', async (_req, res) => {
  const u = await userById(me(res).id)
  res.json({ recoveryEmail: recoveryOf(u) })
})

account.post('/recovery-email', async (req, res) => {
  const body = z.object({ email: z.string().trim().toLowerCase().max(200) }).safeParse(req.body)
  if (!body.success || !EMAIL.test(body.data.email)) return res.status(400).json({ error: 'Type a valid email address.' })
  if (!cfg.allowInternalRecovery && body.data.email.endsWith(`@${cfg.mailDomain}`))
    return res.status(400).json({ error: `Use a personal address (e.g. Gmail), not a @${cfg.mailDomain} one: you need it when you can't sign in here.` })
  if (!allow(`code:${me(res).id}`, 5, 3600_000)) return res.status(429).json({ error: 'Too many codes sent. Try again in an hour.' })
  const code = await newCode(me(res).id, body.data.email)
  try {
    await sendSystemMail(
      body.data.email,
      `Your confirmation code: ${code}`,
      [`Your code to confirm this recovery email for ${me(res).email} is:`, '', `    ${code}`, '', 'It works for 15 minutes.', "Didn't ask for this? Ignore this email."].join('\n'),
    )
  } catch (e) {
    console.error('account.recoveryEmail.send failed:', e)
    return res.status(502).json({ error: 'The confirmation code could not be sent right now. Please try again.' })
  }
  res.json({ ok: true, sentTo: mask(body.data.email) })
})

account.post('/recovery-email/verify', async (req, res) => {
  const body = z.object({ code: z.string().trim().regex(/^\d{6}$/) }).safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: 'Type the 6 digits from the email.' })
  const r = await checkCode(me(res).id, body.data.code)
  if ('error' in r) return res.status(400).json({ error: r.error })
  try {
    await setRecoveryEmail(me(res).id, r.email)
    await dropCode(me(res).id)
  } catch (e) {
    console.error('account.recoveryEmail.verify failed:', e)
    return res.status(500).json({ error: 'Could not save the recovery email right now. Please try again.' })
  }
  await audit(me(res), 'account.recoveryEmail.set', me(res).email, 'ok', `Set their recovery email to ${mask(r.email)}`)
  res.json({ ok: true, recoveryEmail: r.email })
})

account.delete('/recovery-email', async (_req, res) => {
  await setRecoveryEmail(me(res).id, null)
  await audit(me(res), 'account.recoveryEmail.remove', me(res).email, 'ok', 'Removed their recovery email')
  res.json({ ok: true })
})

// ---------------------------------------------------------------- app passwords (phones, Outlook)
const myMailbox = async (res: { locals: Record<string, unknown> }) => {
  const id = await userAccountId(me(res).email.split('@')[0])
  if (!id) throw Object.assign(new Error('You have no mailbox yet, so app passwords are not available.'), { status: 409 })
  return id
}

account.get('/app-passwords', async (_req, res) => {
  const list = await listAppPasswords(await myMailbox(res))
  res.json({
    list,
    max: MAX_APP_PASSWORDS,
    setup: { username: me(res).email, server: cfg.mailHost, imap: { port: 993, security: 'SSL/TLS' }, smtp: { port: 465, security: 'SSL/TLS' } },
  })
})

account.post('/app-passwords', async (req, res) => {
  const body = z.object({ name: z.string().trim().min(1).max(60) }).safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: 'Give it a name, e.g. "My phone" (up to 60 characters).' })
  if (!allow(`app-pw:${me(res).id}`, 10, 3600_000)) return res.status(429).json({ error: 'Too many app passwords made this hour. Try again later.' })
  const box = await myMailbox(res)
  if ((await listAppPasswords(box)).length >= MAX_APP_PASSWORDS)
    return res.status(409).json({ error: `You already have ${MAX_APP_PASSWORDS} app passwords. Delete one you no longer use first.` })
  try {
    const made = await createAppPassword(box, body.data.name)
    await audit(me(res), 'account.appPassword.create', me(res).email, 'ok', `Created app password "${body.data.name}"`)
    res.json({ id: made.id, name: body.data.name, secret: made.secret })
  } catch (e) {
    console.error('account.appPassword.create failed:', e)
    await audit(me(res), 'account.appPassword.create', me(res).email, 'failed', String(e))
    res.status(502).json({ error: 'Could not create the app password right now. Please try again.' })
  }
})

account.delete('/app-passwords/:id', async (req, res) => {
  const box = await myMailbox(res)
  const found = (await listAppPasswords(box)).find((p) => p.id === req.params.id)
  if (!found) return res.status(404).json({ error: 'That app password is already gone.' })
  await destroyAppPasswords(box, [found.id])
  await audit(me(res), 'account.appPassword.remove', me(res).email, 'ok', `Removed app password "${found.description}"`)
  res.json({ ok: true })
})

// ---------------------------------------------------------------- calendar settings
account.get('/settings', async (_req, res) => {
  res.json({ timeZone: await zoneOf(me(res).id) })
})

account.put('/time-zone', async (req, res) => {
  const zone = (req.body ?? {}).timeZone
  if (!isZone(zone)) return res.status(400).json({ error: 'Unknown time zone.' })
  await setZone(me(res).id, zone)
  res.json({ ok: true })
})
