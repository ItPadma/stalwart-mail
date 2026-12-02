import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from 'react-oidc-context'
import { getSession, jmap, mailAccountId, type Session } from './jmap'
import Compose from './Compose'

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
  textBody: BodyPart[]
  bodyValues: Record<string, { value: string }>
  attachments: { name: string | null; size: number }[]
}

const ROLE_ORDER = ['inbox', 'drafts', 'sent', 'archive', 'junk', 'trash']
const rank = (m: Mailbox) => {
  const i = m.role ? ROLE_ORDER.indexOf(m.role) : -1
  return i === -1 ? 100 + m.sortOrder : i
}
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
    const acc = mailAccountId(session)
    try {
      const res = await jmap(token.current, session, [
        ['Email/get', { accountId: acc, ids: [id], properties: ['from', 'to', 'cc', 'subject', 'receivedAt', 'preview', 'keywords', 'hasAttachment', 'textBody', 'bodyValues', 'attachments'], fetchTextBodyValues: true }, 'g'],
        ['Email/set', { accountId: acc, update: { [id]: { 'keywords/$seen': true } } }, 's'],
      ])
      setOpen(res[0][1].list[0])
      setEmails((list) => list.map((m) => (m.id === id ? { ...m, keywords: { ...m.keywords, $seen: true } } : m)))
      await loadMailboxes(session) // refresh unread counts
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
            onClick={() => { setComposing(true); setOpen(null); setNotice('') }}
          >
            ✏️ New email
          </button>
          {mailboxes.map((m) => (
            <button
              key={m.id}
              onClick={() => { setCurrent(m.id); setComposing(false) }}
              className={`flex w-full justify-between rounded px-3 py-2 text-left hover:bg-gray-200 ${m.id === current ? 'bg-gray-200 font-semibold' : ''}`}
            >
              <span>{m.name}</span>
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
          {!composing && !open && <p className="text-gray-500">Select an email to read it.</p>}
          {!composing && open && (
            <>
              <h1 className="mb-2 text-lg font-semibold">{open.subject || '(no subject)'}</h1>
              <div className="mb-4 space-y-0.5 text-gray-600">
                <div>From: {names(open.from)}</div>
                <div>To: {names(open.to)}</div>
                {open.cc && <div>Cc: {names(open.cc)}</div>}
                <div>{when(open.receivedAt)}</div>
              </div>
              {open.attachments?.length > 0 && (
                <ul className="mb-4 flex flex-wrap gap-2">
                  {open.attachments.map((a, i) => (
                    <li key={i} className="rounded border px-2 py-1">
                      📎 {a.name || 'attachment'} ({sizeText(a.size)})
                    </li>
                  ))}
                </ul>
              )}
              <pre className="whitespace-pre-wrap font-sans">{bodyText(open)}</pre>
            </>
          )}
        </article>
      </div>
    </div>
  )
}
