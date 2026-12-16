import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cfg } from './config.js'
import { kc } from './keycloak.js'
import { accountForAddress, createUser, submitAs } from './stalwart.js'

// Account security: recovery email, forgot-password links, sign-in lock.
//   - The recovery email is a Keycloak user attribute "recoveryEmail" (a personal address, e.g. Gmail):
//     the work address can't receive a reset link for someone who can't sign in.
//   - Reset links are random, valid 30 minutes, usable once; only their hash is stored.
//   - Codes and links are sent from the system mailbox (noreply@<domain>), created on first use.

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const MIN_PASSWORD = 10

// ---------------------------------------------------------------- small JSON stores in /data
async function load<T>(name: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(join('/data', name), 'utf8')) as T
  } catch {
    return fallback
  }
}
const store = (name: string, v: unknown) => writeFile(join('/data', name), JSON.stringify(v, null, 2))

// ---------------------------------------------------------------- rate limits (in memory)
const hits = new Map<string, number[]>()
// true = allowed. e.g. allow('forgot-ip:1.2.3.4', 5, 3600_000) = 5 per hour
export function allow(key: string, max: number, windowMs: number) {
  const now = Date.now()
  if (hits.size > 1000) {
    for (const [k, ts] of hits) {
      const fresh = ts.filter((t) => now - t < windowMs)
      if (fresh.length) hits.set(k, fresh)
      else hits.delete(k)
    }
  }
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs)
  if (list.length >= max) {
    hits.set(key, list)
    return false
  }
  list.push(now)
  hits.set(key, list)
  return true
}

// ---------------------------------------------------------------- mail from the system mailbox
let systemAccount: string | null = null
async function systemAccountId() {
  if (systemAccount) return systemAccount
  let id = await accountForAddress(cfg.systemSender)
  if (!id) {
    // first use: a small mailbox nobody signs in to (replies to it just sit there)
    id = await createUser({ name: cfg.systemSender.split('@')[0], description: 'Mail system (no reply)', quotaBytes: 200 * 1024 ** 2 })
    console.log(`created the system mailbox ${cfg.systemSender}`)
  }
  systemAccount = id
  return id
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// Plain text + an HTML copy, so links can be clicked (http(s) links in the text become <a>)
// Header text with non-ASCII letters (e.g. an event title) in RFC 2047 form
const header = (v: string) => (/^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, 'utf8').toString('base64')}?=`)

export async function sendSystemMail(to: string, subject: string, body: string, fromName = 'Mail system') {
  const account = await systemAccountId()
  const footer = 'Sent automatically by the mail system. Please do not reply.'
  const text = `${body}\n\n-- \n${footer}\n`
  const html =
    '<!doctype html><html><body style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#111">' +
    body
      .split(/\n{2,}/)
      .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>').replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" style="color:#1e40af">${u}</a>`)}</p>`)
      .join('') +
    `<p style="color:#6b7280;font-size:12px">-- <br>${footer}</p></body></html>`
  const boundary = `b-${randomUUID()}`
  const raw = [
    `From: ${header(fromName)} <${cfg.systemSender}>`,
    `To: <${to}>`,
    `Subject: ${header(subject)}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomUUID()}@${cfg.mailDomain}>`,
    'Auto-Submitted: auto-generated',
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(text, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n'),
    `--${boundary}`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(html, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n'),
    `--${boundary}--`,
    '',
  ].join('\r\n')
  await submitAs(account, Buffer.from(raw, 'utf8'), cfg.systemSender, [to])
}

// ---------------------------------------------------------------- Keycloak user + recovery email
export async function userById(id: string) {
  const client = await kc()
  return client.users.findOne({ id })
}

export async function userByLogin(login: string) {
  const client = await kc()
  const name = login.trim().toLowerCase().replace(new RegExp(`@${cfg.mailDomain.replace('.', '\\.')}$`), '')
  const found = await client.users.find({ username: name, exact: true, briefRepresentation: false })
  return found[0] ?? null
}

export const recoveryOf = (u: { attributes?: Record<string, unknown> } | null | undefined) => {
  const v = u?.attributes?.recoveryEmail
  return (Array.isArray(v) ? v[0] : typeof v === 'string' ? v : null) as string | null
}

// Keep every other field and attribute as it is (Keycloak replaces what is sent)
export async function setRecoveryEmail(userId: string, email: string | null) {
  const client = await kc()
  const u = await client.users.findOne({ id: userId })
  if (!u) throw new Error('User not found')
  const attributes = { ...(u.attributes ?? {}) } as Record<string, string[]>
  if (email) attributes.recoveryEmail = [email]
  else delete attributes.recoveryEmail
  await client.users.update({ id: userId }, { username: u.username, email: u.email, firstName: u.firstName, lastName: u.lastName, enabled: u.enabled, attributes })
  const check = await client.users.findOne({ id: userId })
  if (email && recoveryOf(check) !== email)
    throw new Error('Keycloak did not keep the recovery email. Add the attribute "recoveryEmail" in Realm settings › User profile (see the checklist).')
}

// "s***@gmail.com" for messages shown to the person
export const mask = (email: string) => {
  const [n, d] = email.split('@')
  return `${n.slice(0, 1)}${'*'.repeat(Math.max(2, n.length - 1))}@${d}`
}

// ---------------------------------------------------------------- confirmation codes (6 digits)
type Code = { email: string; hash: string; expires: number; tries: number }
export async function newCode(userId: string, email: string) {
  const codes = await load<Record<string, Code>>('recovery-codes.json', {})
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  codes[userId] = { email, hash: sha(code), expires: Date.now() + 15 * 60_000, tries: 0 }
  await store('recovery-codes.json', codes)
  return code
}
// the email it was for, or an error sentence
export async function checkCode(userId: string, code: string): Promise<{ email: string } | { error: string }> {
  const codes = await load<Record<string, Code>>('recovery-codes.json', {})
  const c = codes[userId]
  if (!c || c.expires < Date.now()) return { error: 'The code has expired. Send a new one.' }
  if (c.tries >= 5) return { error: 'Too many wrong codes. Send a new one.' }
  if (!same(sha(code.trim()), c.hash)) {
    c.tries += 1
    await store('recovery-codes.json', codes)
    return { error: 'That code is not right. Check the latest email and try again.' }
  }
  return { email: c.email } // used up by dropCode() once the address is saved
}
export async function dropCode(userId: string) {
  const codes = await load<Record<string, Code>>('recovery-codes.json', {})
  delete codes[userId]
  await store('recovery-codes.json', codes)
}

// ---------------------------------------------------------------- reset links
type Token = { hash: string; userId: string; username: string; expires: number; used: boolean }
export async function newResetToken(userId: string, username: string) {
  const all = (await load<Token[]>('reset-tokens.json', [])).filter((t) => t.expires > Date.now() && !t.used && t.userId !== userId) // one valid link per person
  const token = randomBytes(32).toString('base64url')
  all.push({ hash: sha(token), userId, username, expires: Date.now() + 30 * 60_000, used: false })
  await store('reset-tokens.json', all)
  return token
}
export async function findResetToken(token: string) {
  const all = await load<Token[]>('reset-tokens.json', [])
  const t = all.find((x) => same(x.hash, sha(token)))
  return t && !t.used && t.expires > Date.now() ? t : null
}
export async function useResetToken(token: string) {
  const all = await load<Token[]>('reset-tokens.json', [])
  for (const t of all) if (same(t.hash, sha(token))) t.used = true
  await store('reset-tokens.json', all.filter((t) => t.expires > Date.now()))
}

// ---------------------------------------------------------------- sign-in lock (Keycloak brute force detection)
export async function isLocked(userId: string) {
  const client = await kc()
  const s = (await client.attackDetection.findOne({ id: userId })) as { disabled?: boolean } | undefined
  return !!s?.disabled
}
export async function unlock(userId: string) {
  const client = await kc()
  await client.attackDetection.del({ id: userId })
}
