import { Router } from 'express'
import { z } from 'zod'
import { audit } from '../audit.js'
import { requireRole, type Admin } from '../auth.js'
import { ROLES } from '../config.js'
import { ALERTS, alertStates, botInfo, lastSnapshot, newRecipientId, readConfig, saveConfig, sendTo } from '../monitor.js'

// Admin › Monitoring
//   super admin, admin, monitoring: server status, alert states, who gets which alert
//   super admin only: add / remove Telegram recipients, tick alerts, send a test message
export const monitoring = Router()
const VIEW = [ROLES.superAdmin, ROLES.admin, ROLES.monitoring]
const admin = (res: { locals: Record<string, unknown> }) => res.locals.admin as Admin

monitoring.get('/', requireRole(...VIEW), async (_req, res) => {
  const [config, states, bot] = await Promise.all([readConfig(), alertStates(), botInfo()])
  const isSuper = admin(res).roles.includes(ROLES.superAdmin)
  res.json({
    snapshot: lastSnapshot(), // null for the first minute after a restart
    alerts: ALERTS.map((a) => ({ ...a, state: states[a.id] ?? { status: 'ok', since: null, lastSent: null, detail: '' }, recipients: config.alerts[a.id] ?? [] })),
    recipients: config.recipients.map((r) => ({ id: r.id, name: r.name, kind: r.kind, addedAt: r.addedAt })),
    pending: isSuper ? config.pending : [],
    telegram: { enabled: bot.enabled, username: bot.username, error: bot.error },
  })
})

// Approve someone who sent /start: they get every alert, untick what they don't need
monitoring.post('/recipients', requireRole(ROLES.superAdmin), async (req, res) => {
  const body = z.object({ chatId: z.number(), name: z.string().trim().min(1).max(60) }).safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: 'Give the recipient a name.' })
  const c = await readConfig()
  const p = c.pending.find((x) => x.chatId === body.data.chatId)
  if (!p) return res.status(404).json({ error: 'This request is no longer waiting. Refresh the page.' })
  const r = { id: newRecipientId(), chatId: p.chatId, name: body.data.name, kind: p.kind, addedAt: new Date().toISOString() }
  c.recipients.push(r)
  c.pending = c.pending.filter((x) => x.chatId !== p.chatId)
  for (const a of ALERTS) c.alerts[a.id] = [...(c.alerts[a.id] ?? []), r.id]
  await saveConfig(c)
  await sendTo(r.chatId, `✅ You now receive alerts from the mail server (as "${r.name}").`).catch(() => {})
  await audit(admin(res), 'monitor.recipient.add', r.name, 'ok', `Added ${r.kind === 'group' ? 'group' : 'person'} "${r.name}" to the Telegram alerts (all alerts on)`)
  res.json({ ok: true })
})

monitoring.delete('/pending/:chatId', requireRole(ROLES.superAdmin), async (req, res) => {
  const c = await readConfig()
  const p = c.pending.find((x) => String(x.chatId) === req.params.chatId)
  c.pending = c.pending.filter((x) => String(x.chatId) !== req.params.chatId)
  await saveConfig(c)
  if (p) await audit(admin(res), 'monitor.recipient.ignore', p.name, 'ok', `Ignored the request from "${p.name}"`)
  res.json({ ok: true })
})

monitoring.delete('/recipients/:id', requireRole(ROLES.superAdmin), async (req, res) => {
  const c = await readConfig()
  const r = c.recipients.find((x) => x.id === req.params.id)
  if (!r) return res.status(404).json({ error: 'Recipient not found.' })
  c.recipients = c.recipients.filter((x) => x.id !== r.id)
  for (const k of Object.keys(c.alerts)) c.alerts[k] = c.alerts[k].filter((id) => id !== r.id)
  await saveConfig(c)
  await sendTo(r.chatId, 'You no longer receive alerts from the mail server.').catch(() => {})
  await audit(admin(res), 'monitor.recipient.remove', r.name, 'ok', `Removed "${r.name}" from the Telegram alerts`)
  res.json({ ok: true })
})

// One tick: alert X for recipient Y on or off
monitoring.put('/alerts/:alertId/:recipientId', requireRole(ROLES.superAdmin), async (req, res) => {
  const body = z.object({ on: z.boolean() }).safeParse(req.body)
  const alert = ALERTS.find((a) => a.id === req.params.alertId)
  const c = await readConfig()
  const r = c.recipients.find((x) => x.id === req.params.recipientId)
  if (!body.success || !alert || !r) return res.status(400).json({ error: 'Unknown alert or recipient.' })
  const list = new Set(c.alerts[alert.id] ?? [])
  if (body.data.on) list.add(r.id)
  else list.delete(r.id)
  c.alerts[alert.id] = [...list]
  await saveConfig(c)
  await audit(admin(res), 'monitor.alert.edit', alert.name, 'ok', `${alert.name}: ${r.name} ${body.data.on ? 'on' : 'off'}`)
  res.json({ ok: true })
})

monitoring.post('/recipients/:id/test', requireRole(ROLES.superAdmin), async (req, res) => {
  const c = await readConfig()
  const r = c.recipients.find((x) => x.id === req.params.id)
  if (!r) return res.status(404).json({ error: 'Recipient not found.' })
  try {
    await sendTo(r.chatId, `🧪 Test message from the mail server, sent by ${admin(res).name || admin(res).email}. Alerts will look like this.`)
    await audit(admin(res), 'monitor.test', r.name, 'ok', `Sent a test message to "${r.name}"`)
    res.json({ ok: true })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await audit(admin(res), 'monitor.test', r.name, 'failed', `Test message to "${r.name}" failed: ${msg}`)
    res.status(502).json({ error: `Telegram didn't accept it: ${msg}` })
  }
})
