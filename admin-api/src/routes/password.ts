import { Router, type Request } from 'express'
import { z } from 'zod'
import { audit } from '../audit.js'
import type { Admin } from '../auth.js'
import { cfg } from '../config.js'
import { kc } from '../keycloak.js'
import { allow, findResetToken, mask, MIN_PASSWORD, newResetToken, recoveryOf, sendSystemMail, unlock, userById, userByLogin, useResetToken } from '../security.js'

// Forgot password, WITHOUT signing in (mounted before the sign-in check):
//   POST /public/forgot      { login }            -> { status: sent | no-recovery | not-found | disabled }
//   GET  /public/reset/:token                     -> is the link still valid?
//   POST /public/reset       { token, password }  -> new password, link used up, sign-in lock cleared
export const password = Router()

const ip = (req: Request) => String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim()
const self = (username: string): Admin => ({ id: 'self', email: `${username}@${cfg.mailDomain} (self, reset link)`, name: '', roles: [] })

password.post('/forgot', async (req, res) => {
  const body = z.object({ login: z.string().trim().min(1).max(120) }).safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: 'Type your username or work email address.' })
  if (!allow(`forgot-ip:${ip(req)}`, 30, 3600_000)) return res.status(429).json({ error: 'Too many requests from this device. Try again in an hour.' })

  const u = await userByLogin(body.data.login).catch(() => null)
  if (!u?.id) return res.json({ status: 'not-found' })
  const who = self(u.username!)
  if (!u.enabled) return res.json({ status: 'disabled' })
  const to = recoveryOf(u)
  if (!to) {
    await audit(who, 'password.reset.request', u.username!, 'failed', `No recovery email on this account (from ${ip(req) || 'unknown address'})`)
    return res.json({ status: 'no-recovery' })
  }
  if (!allow(`forgot-user:${u.id}`, 3, 3600_000))
    return res.status(429).json({ error: 'A reset link was already sent 3 times this hour. Check the recovery inbox (and its spam folder), or try again later.' })

  try {
    const token = await newResetToken(u.id, u.username!)
    const link = `${cfg.webUrl}/reset-password?token=${token}`
    await sendSystemMail(
      to,
      'Reset your mail password',
      [
        `Hello ${u.firstName || u.username},`,
        '',
        `Someone (hopefully you) asked to reset the password of ${u.username}@${cfg.mailDomain}.`,
        '',
        'Open this link to create a new password. It works once, for 30 minutes:',
        link,
        '',
        "Didn't ask for this? Ignore this email: your password stays the same.",
      ].join('\n'),
    )
    await audit(who, 'password.reset.request', u.username!, 'ok', `Reset link sent to the recovery email (from ${ip(req) || 'unknown address'})`)
    res.json({ status: 'sent', sentTo: mask(to) })
  } catch (e) {
    console.error('forgot password:', e)
    await audit(who, 'password.reset.request', u.username!, 'failed', `Could not send: ${e instanceof Error ? e.message : String(e)}`)
    res.status(502).json({ error: 'The email could not be sent right now. Try again in a few minutes, or ask the administrator.' })
  }
})

password.get('/reset/:token', async (req, res) => {
  if (!allow(`reset-ip:${ip(req)}`, 30, 3600_000)) return res.status(429).json({ error: 'Too many attempts. Try again in an hour.' })
  const t = await findResetToken(String(req.params.token))
  res.json({ valid: !!t })
})

password.post('/reset', async (req, res) => {
  const body = z.object({ token: z.string().min(20).max(200), password: z.string().min(MIN_PASSWORD).max(128) }).safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: `The new password needs at least ${MIN_PASSWORD} characters.` })
  if (!allow(`reset-ip:${ip(req)}`, 30, 3600_000)) return res.status(429).json({ error: 'Too many attempts. Try again in an hour.' })
  const t = await findResetToken(body.data.token)
  if (!t) return res.status(400).json({ error: 'This link has expired or was already used. Ask for a new one.' })
  try {
    const client = await kc()
    await client.users.resetPassword({ id: t.userId, credential: { type: 'password', value: body.data.password, temporary: false } })
    await useResetToken(body.data.token)
    await unlock(t.userId).catch(() => {}) // a locked-out person can sign in right away
    await client.users.logout({ id: t.userId }).catch(() => {}) // other devices must sign in again
    await audit(self(t.username), 'password.reset.done', t.username, 'ok', 'Password changed with a reset link; signed out everywhere')
    const u = await userById(t.userId)
    res.json({ ok: true, username: u?.username ?? t.username })
  } catch (e) {
    // Keycloak's password policy (e.g. "Invalid password: minimum length 10") comes back as an error
    const raw = (e as { responseData?: { error_description?: string; errorMessage?: string } })?.responseData
    const msg = raw?.error_description ?? raw?.errorMessage ?? (e instanceof Error ? e.message : String(e))
    await audit(self(t.username), 'password.reset.done', t.username, 'failed', msg)
    res.status(400).json({ error: `The password was not accepted: ${msg}` })
  }
})
