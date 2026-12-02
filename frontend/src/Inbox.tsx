import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from 'react-oidc-context'
import { downloadBlob, getSession, jmap, mailAccountId, type Session } from './jmap'
import SafeHtml, { sanitizeEmail } from './SafeHtml'
import Compose, { type ComposeInitial } from './Compose'

type Mailbox = { id: string; name: string; role: string | null; unreadEmails: number; sortOrder: number }
type Address = { name: string | null; email: string }
type EmailSummary = {
  id: string
  from: Address[] | null
  subject: string | null
  receivedAt: string
  preview: string
  keywords: Record<string, boolean>
  hasAttachment: boolean
}
type BodyPart = { partId: string; type: string }
type EmailFull = EmailSummary & {
  to: Address[] | null
  cc: Address[] | null
  replyTo: Address[] | null
  messageId: string[] | null
  references: string[] | null
  textBody: BodyPart[]
  htmlBody: BodyPart[]
  bodyValues: Record<string, { value: string }>
  attachments: Attachment[]
}
type Attachment = { blobId: string; name: string | null; size: number; type: string; cid: string | null; disposition: string | null }

const OWN_DOMAIN = 'company.test'
const htmlOf = (m: EmailFull) =>
  (m.htmlBody ?? [])
    .filter((p) => p.type === 'text/html')
    .map((p) => m.bodyValues[p.partId]?.value ?? '')
    .join('')
const isInlineImage = (a: Attachment) => !!a.cid && a.disposition !== 'attachment' && a.type.startsWith('image/')

const ROLE_ORDER = ['inbox', 'drafts', 'sent', 'archive', 'junk', 'trash']
const rank = (m: Mailbox) => {
  const i = m.role ? ROLE_ORDER.indexOf(m.role) : -1
  return i === -1 ? 100 + m.sortOrder : i
}
// Names shown in the app (the folder keeps its standard role on the server)
const label = (m: Mailbox) => (m.role === 'junk' ? 'Spam' : m.name)
const names = (a: Address[] | null) => a?.map((x) => x.name || x.email).join(', ') || '(unknown)'
const when = (iso: string) => new Date(iso).toLocaleString()
const sizeText = (bytes: number) => (bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`)

// Shows the body as plain text only. HTML mail is turned into text without being displayed,
// so no scripts run and no remote images load (safe default until we add a sanitized HTML view).
function bodyText(m: EmailFull): string {
  return m.textBody
    .map((p) => {
      const v = m.bodyValues[p.partId]?.value ?? ''
      return p.type === 'text/html' ? new DOMParser().parseFromString(v, 'text/html').body.textContent ?? '' : v
    })
    .join('\n')
}

// ---- Reply / forward helpers ----
const addrList = (a: Address[] | null) => (a ?? []).map((x) => x.email)
const unique = (list: string[], without: string) =>
  [...new Set(list.map((e) => e.toLowerCase()))].filter((e) => e !== without.toLowerCase())
const prefixed = (prefix: string, subject: string | null) => {
  const s = subject || ''
  return s.toLowerCase().startsWith(prefix.toLowerCase()) ? s : `${prefix} ${s}`
}

function buildReply(m: EmailFull, me: string, all: boolean): ComposeInitial {
  const sender = addrList(m.replyTo?.length ? m.replyTo : m.from)
  const to = all ? unique([...sender, ...addrList(m.to)], me) : sender
  const cc = all ? unique(addrList(m.cc), me).filter((e) => !to.includes(e)) : []
  const text = bodyText(m).trim()
  const files = (m.attachments ?? []).map((a) => `${a.name || 'attachment'} (${sizeText(a.size)})`)
  const quotedLines = [
    ...(text ? text.split('\n') : []),
    ...(files.length ? [`[${files.length} attachment(s), not included in this reply: ${files.join(', ')}]`] : []),
  ]
  const quoted = quotedLines.map((l) => `> ${l}`).join('\n')
  const msgId = m.messageId?.[0]
  return {
    mode: 'reply',
    to: to.join(', '),
    cc: cc.join(', '),
    subject: prefixed('Re:', m.subject),
    body: `\n\nOn ${when(m.receivedAt)}, ${names(m.from)} wrote:\n${quoted}`,
    inReplyTo: msgId ? [msgId] : undefined,
    references: msgId ? [...(m.references ?? []), msgId] : undefined,
    originalId: m.id,
  }
}

function buildForward(m: EmailFull): ComposeInitial {
  return {
    mode: 'forward',
    subject: prefixed('Fwd:', m.subject),
    body:
      `\n\n---------- Forwarded message ----------\n` +
      `From: ${names(m.from)}\nDate: ${when(m.receivedAt)}\nSubject: ${m.subject || ''}\nTo: ${names(m.to)}\n\n` +
      bodyText(m),
    existing: m.attachments ?? [],
    originalId: m.id,
  }
}

export default function Inbox() {
  const auth = useAuth()
  const token = useRef('')
  token.current = auth.user?.access_token ?? '' // always the newest token, even after silent renew

  const [session, setSession] = useState<Session | null>(null)
  const [mailboxes, setMailboxes] = useState<Mailbox[]>([])
  const [current, setCurrent] = useState<string | null>(null)
  const [emails, setEmails] = useState<EmailSummary[]>([])
  const [open, setOpen] = useState<EmailFull | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [composing, setComposing] = useState(false)
  const [opening, setOpening] = useState(false)
  const openSeq = useRef(0) // each click gets a number; only the latest click may show its result
  const [composeInit, setComposeInit] = useState<ComposeInitial>({})
  const [composeKey, setComposeKey] = useState(0) // new key = fresh compose form

  function startCompose(init: ComposeInitial) {
    setComposeInit(init)
    setComposeKey((k) => k + 1)
    setComposing(true)
    setNotice('')
  }
  const [notice, setNotice] = useState('')

  const loadMailboxes = useCallback(async (s: Session) => {
    const [[, res]] = await jmap(token.current, s, [
      ['Mailbox/get', { accountId: mailAccountId(s), ids: null, properties: ['name', 'role', 'unreadEmails', 'sortOrder'] }, 'm'],
    ])
    const list = (res.list as Mailbox[]).sort((a, b) => rank(a) - rank(b))
    setMailboxes(list)
    return list
  }, [])

  // 1. Session + folders (once)
  useEffect(() => {
    ;(async () => {
      try {
        const s = await getSession(token.current)
        const list = await loadMailboxes(s)
        setSession(s)
        setCurrent(list.find((m) => m.role === 'inbox')?.id ?? list[0]?.id ?? null)
      } catch (e) {
        setError(String(e))
      }
    })()
  }, [loadMailboxes])

  // 2. Emails of the chosen folder (newest 50)
  const loadEmails = useCallback(async (s: Session, mailboxId: string) => {
    setLoading(true)
    setOpen(null)
    try {
      const acc = mailAccountId(s)
      const res = await jmap(token.current, s, [
        ['Email/query', { accountId: acc, filter: { inMailbox: mailboxId }, sort: [{ property: 'receivedAt', isAscending: false }], limit: 50 }, 'q'],
        ['Email/get', { accountId: acc, '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' }, properties: ['from', 'subject', 'receivedAt', 'preview', 'keywords', 'hasAttachment'] }, 'g'],
      ])
      setEmails(res[1][1].list)
    } catch (e) {
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (session && current) loadEmails(session, current)
  }, [session, current, loadEmails])

  // 3. Open one email + mark it as read
  async function openEmail(id: string) {
    if (!session) return
    const seq = ++openSeq.current
    const acc = mailAccountId(session)
    setOpening(true)
    setOpen(null)
    try {
      const res = await jmap(token.current, session, [
        [
          'Email/get',
          {
            accountId: acc,
            ids: [id],
            properties: ['from', 'to', 'cc', 'replyTo', 'messageId', 'references', 'subject', 'receivedAt', 'preview', 'keywords', 'hasAttachment', 'textBody', 'htmlBody', 'bodyValues', 'attachments'],
            fetchTextBodyValues: true,
            fetchHTMLBodyValues: true,
            maxBodyValueBytes: 1048576, // text only, max 1 MB; attachments load only when clicked
          },
          'g',
        ],
      ])
      if (seq !== openSeq.current) return // user already clicked another email
      setOpen(res[0][1].list[0])
      setOpening(false)

      // Mark as read in the background
      const wasUnread = !emails.find((m) => m.id === id)?.keywords?.$seen
      if (wasUnread) {
        await jmap(token.current, session, [
          ['Email/set', { accountId: acc, update: { [id]: { 'keywords/$seen': true } } }, 's'],
        ])
        setEmails((list) => list.map((m) => (m.id === id ? { ...m, keywords: { ...m.keywords, $seen: true } } : m)))
        await loadMailboxes(session) // refresh unread counts
      }
    } catch (e) {
      if (seq === openSeq.current) {
        setOpening(false)
        setError(String(e))
      }
    }
  }

  // 4. Actions on the open email
  const roleId = (role: string) => mailboxes.find((m) => m.role === role)?.id
  const currentRole = mailboxes.find((m) => m.id === current)?.role ?? null

  async function moveTo(id: string, targetId: string, message: string) {
    if (!session) return
    try {
      await jmap(token.current, session, [
        ['Email/set', { accountId: mailAccountId(session), update: { [id]: { mailboxIds: { [targetId]: true } } } }, 'm'],
      ])
      setEmails((list) => list.filter((m) => m.id !== id))
      setOpen(null)
      setNotice(message)
      await loadMailboxes(session)
    } catch (e) {
      setError(String(e))
    }
  }

  async function deleteEmail(id: string) {
    if (!session) return
    const trashId = roleId('trash')
    if (trashId && current !== trashId) return moveTo(id, trashId, 'Moved to Deleted Items')
    // Already in Deleted Items: delete for good
    if (!window.confirm('Delete this email permanently? This cannot be undone.')) return
    try {
      await jmap(token.current, session, [['Email/set', { accountId: mailAccountId(session), destroy: [id] }, 'd']])
      setEmails((list) => list.filter((m) => m.id !== id))
      setOpen(null)
      setNotice('Deleted permanently')
      await loadMailboxes(session)
    } catch (e) {
      setError(String(e))
    }
  }

  async function markUnread(id: string) {
    if (!session) return
    try {
      await jmap(token.current, session, [
        ['Email/set', { accountId: mailAccountId(session), update: { [id]: { 'keywords/$seen': null } } }, 'u'],
      ])
      setEmails((list) => list.map((m) => (m.id === id ? { ...m, keywords: { ...m.keywords, $seen: false } } : m)))
      setOpen(null)
      await loadMailboxes(session)
    } catch (e) {
      setError(String(e))
    }
  }

  // 5. Safe HTML view: inline images, remote images on request, downloads
  const [showImages, setShowImages] = useState(false)
  const [cidUrls, setCidUrls] = useState<Record<string, string>>({})

  useEffect(() => {
    setShowImages(false)
    setCidUrls({})
    if (!open || !session) return
    const inline = (open.attachments ?? []).filter(isInlineImage)
    if (inline.length === 0) return
    const urls: Record<string, string> = {}
    let cancelled = false
    Promise.all(
      inline.map(async (a) => {
        const b = await downloadBlob(token.current, session, a.blobId, a.name || 'image', a.type)
        urls[a.cid!.replace(/^<|>$/g, '')] = URL.createObjectURL(b)
      }),
    )
      .then(() => !cancelled && setCidUrls({ ...urls }))
      .catch(() => {})
    return () => {
      cancelled = true
      Object.values(urls).forEach((u) => URL.revokeObjectURL(u))
    }
  }, [open, session])

  const isSpam = currentRole === 'junk'
  const safe = useMemo(() => {
    if (!open || isSpam) return null // spam: plain text only
    const html = htmlOf(open)
    return html ? sanitizeEmail(html, showImages, cidUrls) : null
  }, [open, isSpam, showImages, cidUrls])

  const external = open ? (open.from ?? []).some((a) => !a.email.toLowerCase().endsWith('@' + OWN_DOMAIN)) : false

  async function download(a: Attachment) {
    if (!session) return
    try {
      const b = await downloadBlob(token.current, session, a.blobId, a.name || 'attachment', a.type)
      const url = URL.createObjectURL(b)
      const link = document.createElement('a')
      link.href = url
      link.download = a.name || 'attachment'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 10000)
    } catch (e) {
      setError(String(e))
    }
  }

  return (
    <div className="flex h-screen flex-col text-sm text-gray-900">
      <header className="flex items-center justify-between border-b px-4 py-2">
        <span className="font-semibold">Office Mail</span>
        <span className="flex items-center gap-3">
          <span className="text-gray-600">{auth.user?.profile.email}</span>
          <button className="rounded border px-3 py-1 hover:bg-gray-100" onClick={() => auth.signoutRedirect()}>
            Log out
          </button>
        </span>
      </header>

      {notice && (
        <div className="flex justify-between bg-green-50 px-4 py-2 text-green-700">
          {notice}
          <button onClick={() => setNotice('')}>✕</button>
        </div>
      )}

      {error && (
        <div className="flex justify-between bg-red-50 px-4 py-2 text-red-700">
          {error}
          <button onClick={() => setError('')}>✕</button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* Folders */}
        <nav className="w-52 shrink-0 overflow-y-auto border-r bg-gray-50 p-2">
          <button
            className="mb-2 w-full rounded bg-blue-600 px-3 py-2 text-white hover:bg-blue-700"
            onClick={() => { startCompose({}); setOpen(null) }}
          >
            ✏️ New email
          </button>
          {mailboxes.map((m) => (
            <button
              key={m.id}
              onClick={() => { setCurrent(m.id); setComposing(false) }}
              className={`flex w-full justify-between rounded px-3 py-2 text-left hover:bg-gray-200 ${m.id === current ? 'bg-gray-200 font-semibold' : ''}`}
            >
              <span>{label(m)}</span>
              {m.unreadEmails > 0 && <span className="text-blue-600">{m.unreadEmails}</span>}
            </button>
          ))}
        </nav>

        {/* Email list */}
        <section className="w-96 shrink-0 overflow-y-auto border-r">
          {loading && <p className="p-4 text-gray-500">Loading…</p>}
          {!loading && emails.length === 0 && <p className="p-4 text-gray-500">No emails in this folder.</p>}
          {emails.map((m) => {
            const unread = !m.keywords?.$seen
            return (
              <button
                key={m.id}
                onClick={() => { setComposing(false); openEmail(m.id) }}
                className={`block w-full border-b px-4 py-3 text-left hover:bg-gray-50 ${open?.id === m.id ? 'bg-blue-50' : ''}`}
              >
                <div className="flex justify-between gap-2">
                  <span className={`truncate ${unread ? 'font-semibold' : ''}`}>{names(m.from)}</span>
                  <span className="shrink-0 text-xs text-gray-500">{when(m.receivedAt)}</span>
                </div>
                <div className={`truncate ${unread ? 'font-semibold' : ''}`}>
                  {m.hasAttachment && '📎 '}
                  {m.subject || '(no subject)'}
                </div>
                <div className="truncate text-gray-500">{m.preview}</div>
              </button>
            )
          })}
        </section>

        {/* Reading pane */}
        <article className="min-w-0 flex-1 overflow-y-auto p-6">
          {composing && session && (() => {
            const draftsId = mailboxes.find((m) => m.role === 'drafts')?.id
            const sentId = mailboxes.find((m) => m.role === 'sent')?.id
            if (!draftsId || !sentId) return <p className="text-red-600">Drafts or Sent folder not found.</p>
            const email = String(auth.user?.profile.email ?? session.username)
            return (
              <Compose
                key={composeKey}
                initial={composeInit}
                session={session}
                getToken={() => token.current}
                draftsId={draftsId}
                sentId={sentId}
                fromEmail={email}
                fromName={String(auth.user?.profile.name ?? email)}
                onClose={() => setComposing(false)}
                onSent={() => {
                  setComposing(false)
                  setNotice('Email sent ✓')
                  loadMailboxes(session)
                  if (current) loadEmails(session, current)
                }}
              />
            )
          })()}
          {!composing && opening && <p className="text-gray-500">Opening…</p>}
          {!composing && !opening && !open && <p className="text-gray-500">Select an email to read it.</p>}
          {!composing && open && (
            <>
              <div className="mb-4 flex flex-wrap items-center gap-2">
                {(() => {
                  const me = String(auth.user?.profile.email ?? session?.username ?? '')
                  const btn = 'rounded border px-3 py-1 hover:bg-gray-100'
                  if (currentRole === 'junk') {
                    // Spam: only safe actions
                    return (
                      <>
                        {roleId('inbox') && (
                          <button className={btn} onClick={() => moveTo(open.id, roleId('inbox')!, 'Moved to Inbox (not spam)')}>
                            ✔ Not spam
                          </button>
                        )}
                        <button className={btn} onClick={() => deleteEmail(open.id)}>🗑 Delete</button>
                      </>
                    )
                  }
                  return (
                    <>
                      <button className={btn} onClick={() => startCompose(buildReply(open, me, false))}>↩ Reply</button>
                      <button className={btn} onClick={() => startCompose(buildReply(open, me, true))}>↩↩ Reply all</button>
                      <button className={btn} onClick={() => startCompose(buildForward(open))}>➜ Forward</button>
                      <span className="mx-1 border-l" />
                      <button className={btn} onClick={() => deleteEmail(open.id)}>🗑 Delete</button>
                      <button className={btn} onClick={() => markUnread(open.id)}>✉ Mark unread</button>
                      {roleId('junk') && (
                        <button className={btn} onClick={() => moveTo(open.id, roleId('junk')!, 'Moved to Spam')}>
                          ⚠ Spam
                        </button>
                      )}
                      <select
                        className="rounded border px-2 py-1"
                        value=""
                        onChange={(e) => {
                          const target = mailboxes.find((m) => m.id === e.target.value)
                          if (target) moveTo(open.id, target.id, `Moved to ${label(target)}`)
                        }}
                      >
                        <option value="">Move to…</option>
                        {mailboxes
                          .filter((m) => m.id !== current && m.role !== 'junk') // Spam has its own button
                          .map((m) => (
                            <option key={m.id} value={m.id}>
                              {label(m)}
                            </option>
                          ))}
                      </select>
                    </>
                  )
                })()}
              </div>
              {currentRole === 'junk' && (
                <div className="mb-4 rounded border border-red-300 bg-red-50 p-3 text-red-800">
                  ⚠ <b>This email was marked as spam.</b> Don't click links, open attachments or reply. If you know the
                  sender and expected this email, use <b>Not spam</b>. If unsure, ask IT.
                </div>
              )}
              {!isSpam && external && (
                <div className="mb-4 rounded border border-yellow-300 bg-yellow-50 p-3 text-yellow-900">
                  ⚠ <b>External sender.</b> This email comes from outside the company. Be careful with links and
                  attachments, especially if it asks for passwords, payments or urgent action.
                </div>
              )}
              <h1 className="mb-2 text-lg font-semibold">{open.subject || '(no subject)'}</h1>
              <div className="mb-4 space-y-0.5 text-gray-600">
                <div>From: {names(open.from)}</div>
                <div>To: {names(open.to)}</div>
                {open.cc && <div>Cc: {names(open.cc)}</div>}
                <div>{when(open.receivedAt)}</div>
              </div>
              {open.attachments?.filter((a) => !isInlineImage(a)).length > 0 && (
                <ul className="mb-4 flex flex-wrap gap-2">
                  {open.attachments
                    .filter((a) => !isInlineImage(a))
                    .map((a, i) => (
                      <li key={i}>
                        {isSpam ? (
                          <span className="inline-block rounded border px-2 py-1 text-gray-500">
                            📎 {a.name || 'attachment'} ({sizeText(a.size)})
                          </span>
                        ) : (
                          <button className="rounded border px-2 py-1 hover:bg-gray-100" title="Download" onClick={() => download(a)}>
                            ⬇ {a.name || 'attachment'} ({sizeText(a.size)})
                          </button>
                        )}
                      </li>
                    ))}
                </ul>
              )}
              {safe && safe.blocked > 0 && !showImages && (
                <div className="mb-4 flex items-center justify-between rounded border bg-gray-50 px-3 py-2 text-gray-700">
                  <span>🛡 {safe.blocked} remote image(s) blocked to protect your privacy.</span>
                  <button className="rounded border px-2 py-1 hover:bg-gray-100" onClick={() => setShowImages(true)}>
                    Show images
                  </button>
                </div>
              )}
              {safe ? <SafeHtml html={safe.html} /> : <pre className="whitespace-pre-wrap font-sans">{bodyText(open)}</pre>}
            </>
          )}
        </article>
      </div>
    </div>
  )
}
