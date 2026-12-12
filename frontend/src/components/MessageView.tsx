import { AlertTriangle, CalendarDays, Download, Paperclip, ShieldAlert, ShieldCheck } from 'lucide-react'
import { Link } from 'react-router'
import { useEffect, useMemo, useState } from 'react'
import { OWN_DOMAIN, TEXT } from '../config'
import { useEmail, useMarkSeen } from '../hooks/useMail'
import { useMailApi } from '../hooks/useMailApi'
import { useNotice } from '../hooks/useNotice'
import type { Attachment, Mailbox } from '../types/mail'
import { bodyText, firstName, htmlOf, isInlineImage, names, sizeText, when } from '../utils/format'
import Avatar from './Avatar'
import { sanitizeEmail } from '../utils/sanitize'
import MessageToolbar, { ReplyBar } from './MessageActions'
import SafeHtml from './SafeHtml'

type Props = { id: string; mailbox: Mailbox; backTo?: string; backLabel?: string }

export default function MessageView({ id, mailbox, backTo, backLabel }: Props) {
  const { api } = useMailApi()
  const { data: email, isLoading, error } = useEmail(id)
  const markSeen = useMarkSeen()
  const { fail } = useNotice()
  const [showImages, setShowImages] = useState(false)
  const [cidUrls, setCidUrls] = useState<Record<string, string>>({})
  const isSpam = mailbox.role === 'junk'

  // Mark as read when opened
  useEffect(() => {
    if (!api || !email || email.keywords?.$seen) return
    markSeen(email.id, true).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, email?.id])

  // Inline images (logos inside the email) are downloaded with our login and shown locally
  useEffect(() => {
    setShowImages(false)
    setCidUrls({})
    if (!api || !email || isSpam) return
    const inline = (email.attachments ?? []).filter(isInlineImage)
    if (inline.length === 0) return
    const urls: Record<string, string> = {}
    let cancelled = false
    Promise.all(
      inline.map(async (a) => {
        urls[a.cid!.replace(/^<|>$/g, '')] = URL.createObjectURL(await api.download(a))
      }),
    )
      .then(() => !cancelled && setCidUrls({ ...urls }))
      .catch(() => {})
    return () => {
      cancelled = true
      Object.values(urls).forEach((u) => URL.revokeObjectURL(u))
    }
  }, [api, email, isSpam])

  const safe = useMemo(() => {
    if (!email || isSpam) return null // spam: plain text only
    const html = htmlOf(email)
    return html ? sanitizeEmail(html, showImages, cidUrls) : null
  }, [email, isSpam, showImages, cidUrls])

  async function download(a: Attachment) {
    try {
      const url = URL.createObjectURL(await api!.download(a))
      const link = document.createElement('a')
      link.href = url
      link.download = a.name || 'attachment'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 10000)
    } catch (e) {
      fail(e)
    }
  }

  if (isLoading)
    return (
      <div className="mx-auto max-w-4xl space-y-3 pt-2">
        <div className="h-6 w-2/3 animate-shimmer rounded-lg bg-[linear-gradient(90deg,#f3f4f6_25%,#e5e7eb_45%,#f3f4f6_65%)] bg-[length:400%_100%]" />
        <div className="h-4 w-1/3 animate-shimmer rounded-lg bg-[linear-gradient(90deg,#f3f4f6_25%,#e5e7eb_45%,#f3f4f6_65%)] bg-[length:400%_100%]" />
        <div className="h-40 animate-shimmer rounded-xl bg-[linear-gradient(90deg,#f3f4f6_25%,#e5e7eb_45%,#f3f4f6_65%)] bg-[length:400%_100%]" />
      </div>
    )
  if (error) return <p className="text-red-600">{String(error)}</p>
  if (!email) return <p className="text-gray-500">This email no longer exists.</p>

  const external = (email.from ?? []).some((a) => !a.email.toLowerCase().endsWith('@' + OWN_DOMAIN))
  // The nameless text/calendar part of an invitation is the invite itself (shown as the banner), not a file: hide it; event.ics stays
  const calendarPart = (a: { type: string; name?: string | null }) => !a.name && a.type.toLowerCase().startsWith('text/calendar')
  const files = (email.attachments ?? []).filter((a) => !isInlineImage(a) && !calendarPart(a))
  const sender = email.from?.[0]
  // Meeting invitation (.ics): it is also in the calendar, where it can be answered
  const invite = (email.attachments ?? []).some((a) => a.type.toLowerCase().startsWith('text/calendar') || (a.name ?? '').toLowerCase().endsWith('.ics'))

  return (
    <div className="mx-auto max-w-4xl animate-slide-in-right pt-1 md:animate-fade-up">
      <MessageToolbar email={email} mailbox={mailbox} backTo={backTo} backLabel={backLabel} />

      {isSpam && (
        <div className="mb-4 flex gap-2 rounded-xl bg-red-50 p-3 text-red-800">
          <ShieldAlert size={18} className="mt-0.5 shrink-0" />
          <div>
            <b>This email was marked as spam.</b> Don't click links, open attachments or reply. If you know the sender and
            expected this email, use <b>Not spam</b>. {TEXT.spamHelp}
          </div>
        </div>
      )}
      {!isSpam && external && (
        <div className="mb-4 flex gap-2 rounded-xl bg-amber-50 p-3 text-amber-900">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <div>
            <b>External sender.</b> This email comes from outside the company. Be careful with links and attachments,
            especially if it asks for passwords, payments or urgent action.
          </div>
        </div>
      )}

      {invite && !isSpam && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl bg-brand-50 p-3 text-brand-900">
          <CalendarDays size={18} className="shrink-0" />
          <span className="flex-1">This is a meeting invitation. It is in your calendar, where you can accept or decline.</span>
          <Link to="/calendar" className="rounded-full bg-white px-3 py-1.5 text-sm font-medium text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50">
            Open calendar
          </Link>
        </div>
      )}
      <h1 className="mb-3 break-words text-xl font-semibold">{email.subject || '(no subject)'}</h1>
      <div className="mb-4 flex gap-3">
        <Avatar name={firstName(email.from)} />
        <div className="min-w-0 flex-1 break-words text-gray-600">
          <div className="text-gray-900">
            <b>{sender?.name || sender?.email || '(unknown)'}</b>
            {sender?.name && <span className="text-gray-500"> &lt;{sender.email}&gt;</span>}
          </div>
          <div>To: {names(email.to)}</div>
          {email.cc && <div>Cc: {names(email.cc)}</div>}
          <div className="text-xs text-gray-500">{when(email.receivedAt)}</div>
        </div>
      </div>

      {files.length > 0 && (
        <ul className="mb-4 flex flex-wrap gap-2">
          {files.map((a, i) => (
            <li key={i} className="max-w-full">
              {isSpam ? (
                <span className="inline-flex max-w-full items-center gap-2 rounded-xl bg-gray-50 px-3 py-2 text-gray-500">
                  <Paperclip size={14} className="shrink-0" />
                  <span className="truncate">{a.name || 'attachment'}</span> ({sizeText(a.size)})
                </span>
              ) : (
                <button
                  className="inline-flex max-w-full items-center gap-2 rounded-xl bg-gray-50 px-3 py-2 hover:bg-gray-100"
                  title="Download"
                  onClick={() => download(a)}
                >
                  <Download size={14} className="shrink-0 text-brand-800" />
                  <span className="truncate">{a.name || 'attachment'}</span>
                  <span className="shrink-0 text-gray-500">({sizeText(a.size)})</span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {safe && safe.blocked > 0 && !showImages && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-gray-50 px-3 py-2 text-gray-700">
          <span className="flex items-center gap-2">
            <ShieldCheck size={16} className="text-brand-800" /> {safe.blocked} remote image(s) blocked to protect your privacy.
          </span>
          <button className="rounded-full bg-white px-3 py-1 shadow-sm ring-1 ring-black/5 hover:bg-gray-100" onClick={() => setShowImages(true)}>
            Show images
          </button>
        </div>
      )}

      <div className="border-t border-gray-100 pt-4">
        {safe ? <SafeHtml html={safe.html} /> : <pre className="whitespace-pre-wrap break-words font-sans">{bodyText(email)}</pre>}
      </div>

      {!isSpam && <ReplyBar email={email} mailbox={mailbox} />}
    </div>
  )
}
