import { timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Request, Response } from 'express'
import { cfg, ROLES } from '../config.js'
import { kc } from '../keycloak.js'
import { audit } from '../audit.js'
import type { Admin } from '../auth.js'
import { inspect, isReleased, RELEASE_HEADER, store } from '../quarantine.js'
import { listMailingLists } from '../stalwart.js'

// Stalwart MTA Hook.
// Stage "data": virus scan + risky file types -> quarantine (see quarantine.ts).
//   incoming (sender not signed in): risky or virus -> held in quarantine (virus = delete-only)
//   outgoing (staff signed in):      virus -> refused with a message; risky -> held for admin approval
// Stage "rcpt": who may send to a group account (e.g. all-staff@)?
//   - outside senders (not signed in): refused
//   - admins and super admins: allowed
//   - "Everyone in the company can send" ticked: every signed-in staff member allowed
//   - otherwise: only the people in "Who can send"
// Every other recipient is accepted without checks. Set up in Stalwart:
// Settings › MTA › Filters › MTA Hooks, URL http://admin-api:3000/admin-api/mta-hook, stage rcpt,
// Basic auth user "stalwart" + MTA_HOOK_SECRET.

type Rule = { everyone: boolean; senders: string[] }
type Snapshot = { lists: Map<string, Rule>; admins: Set<string>; at: number }
let cache: Snapshot | null = null
const CACHE_MS = 30_000 // changes in the admin page apply within 30 seconds

async function snapshot(): Promise<Snapshot> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache
  const [lists, rulesRaw, client] = await Promise.all([
    listMailingLists(),
    readFile(cfg.listsFile, 'utf8').then((t) => JSON.parse(t) as Record<string, Rule | string[]>).catch(() => ({}) as Record<string, Rule | string[]>),
    kc(),
  ])
  const [supers, admins] = await Promise.all([
    client.roles.findUsersWithRole({ name: ROLES.superAdmin, max: 500 }),
    client.roles.findUsersWithRole({ name: ROLES.admin, max: 500 }),
  ])
  const rule = (name: string): Rule => {
    const r = rulesRaw[name]
    return Array.isArray(r) ? { everyone: false, senders: r } : (r ?? { everyone: false, senders: [] })
  }
  cache = {
    lists: new Map(lists.map((l) => [`${l.name}@${cfg.mailDomain}`.toLowerCase(), rule(l.name)])),
    admins: new Set([...supers, ...admins].map((u) => (u.email ?? `${u.username}@${cfg.mailDomain}`).toLowerCase())),
    at: Date.now(),
  }
  return cache
}

function authorized(req: Request) {
  const header = req.headers.authorization ?? ''
  const expected = 'Basic ' + Buffer.from(`stalwart:${cfg.mtaHookSecret}`).toString('base64')
  const a = Buffer.from(header)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

// The one rule, used by the hook (real lock) and by the web app (warning before Send).
// sender: the signed-in person's address, or null for outside senders. Returns null = allowed, or the reason.
export async function refusal(sender: string | null, recipient: string): Promise<string | null> {
  const rcpt = recipient.toLowerCase()
  const snap = await snapshot()
  const rule = snap.lists.get(rcpt)
  if (!rule) return null // not a group account
  if (!sender) return `Only company staff can send to ${rcpt}.`
  const s = sender.toLowerCase()
  if (snap.admins.has(s) || rule.everyone || rule.senders.includes(s)) return null
  return `You can't send to ${rcpt}. Please contact your administrator.`
}

const accept = { action: 'accept' }
const reject = (message: string) => ({ action: 'reject', response: { status: 550, enhanced_status: '5.7.1', message } })

const SYSTEM: Admin = { id: 'system', email: 'system (mail scan)', name: 'system', roles: [] }

export async function mtaHook(req: Request, res: Response) {
  if (!cfg.mtaHookSecret || !authorized(req)) return res.status(401).json({ error: 'unauthorized' })
  const stage = String(req.body?.context?.stage ?? '').toLowerCase()
  const login = req.body?.context?.sasl?.login as string | undefined
  const sender = login ? (login.includes('@') ? login : `${login}@${cfg.mailDomain}`).toLowerCase() : null

  if (stage === 'data') {
    try {
      return res.json(await dataStage(req.body, sender))
    } catch (e) {
      // Never deliver an unchecked email: answer with an error, Stalwart tells the sender to try again later
      console.error('mta-hook data error:', e)
      return res.status(500).json({ error: 'scan failed' })
    }
  }

  try {
    const to = (req.body?.envelope?.to ?? []) as { address: string }[]
    const rcpt = to[to.length - 1]?.address // the recipient of this RCPT TO
    if (!rcpt) return res.json(accept)
    const reason = await refusal(sender, rcpt)
    return res.json(reason ? reject(reason) : accept)
  } catch (e) {
    // If the check itself fails, let the mail through (better than losing company mail) and log it
    console.error('mta-hook error, accepting:', e)
    return res.json(accept)
  }
}

async function dataStage(body: any, sender: string | null) {
  const headers = (body?.message?.headers ?? []) as [string, string][]
  const mark = headers.find(([n]) => n.toLowerCase() === RELEASE_HEADER.toLowerCase())
  if (mark && isReleased(mark[1])) return accept // released from quarantine by an admin

  const raw = Buffer.from(headers.map(([n, v]) => `${n}:${v}`).join('') + '\r\n' + String(body?.message?.contents ?? ''), 'utf8')
  const verdict = await inspect(raw)
  if (!verdict.held) return accept

  const to = ((body?.envelope?.to ?? []) as { address: string }[]).map((t) => t.address)
  const mailFrom = String(body?.envelope?.from?.address ?? '')
  if (sender && verdict.virus) {
    await audit(SYSTEM, 'scan.refused', sender, 'ok', `virus ${verdict.virus} to ${to.join(', ')}`)
    return reject(`Your email contains a virus (${verdict.virus}). Please contact your administrator.`)
  }
  const held = await store(raw, {
    direction: sender ? 'outgoing' : 'incoming',
    mailFrom,
    to,
    ...(sender ? { sender } : {}),
    attachments: verdict.attachments,
    reasons: verdict.reasons,
  })
  await audit(SYSTEM, 'quarantine.hold', to.join(', '), 'ok', `${held.id} from ${mailFrom}: ${verdict.reasons.map((r) => r.detail).join('; ')}`)
  return { action: 'discard' } // Stalwart answers "queued" and drops it: the copy is safe in quarantine
}

// Web app, before Send: which of these recipients would be refused for the signed-in person?
export async function canSend(req: Request, res: Response) {
  const me = (res.locals.admin as { email: string }).email
  const list = Array.isArray(req.body?.recipients) ? (req.body.recipients as unknown[]).filter((r): r is string => typeof r === 'string').slice(0, 500) : []
  try {
    const blocked: { address: string; reason: string }[] = []
    for (const address of list) {
      const reason = await refusal(me, address)
      if (reason) blocked.push({ address, reason })
    }
    res.json({ blocked })
  } catch (e) {
    console.error('can-send check failed:', e)
    res.json({ blocked: [] }) // the hook still protects the group accounts
  }
}
