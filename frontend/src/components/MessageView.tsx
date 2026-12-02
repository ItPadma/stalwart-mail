import { useEffect, useMemo, useState } from 'react'
import { OWN_DOMAIN, TEXT } from '../config'
import { useEmail, useRefreshMail } from '../hooks/useMail'
import { useMailApi } from '../hooks/useMailApi'
import { useNotice } from '../hooks/useNotice'
import type { Attachment, Mailbox } from '../types/mail'
import { bodyText, htmlOf, isInlineImage, names, sizeText, when } from '../utils/format'
import { sanitizeEmail } from '../utils/sanitize'
import MessageActions from './MessageActions'
import SafeHtml from './SafeHtml'

export default function MessageView({ id, mailbox }: { id: string; mailbox: Mailbox }) {
  const { api } = useMailApi()
  const { data: email, isLoading, error } = useEmail(id)
  const refresh = useRefreshMail()
  const { fail } = useNotice()
  const [showImages, setShowImages] = useState(false)
  const [cidUrls, setCidUrls] = useState<Record<string, string>>({})
  const isSpam = mailbox.role === 'junk'

  // Mark as read when opened
  useEffect(() => {
    if (!api || !email || email.keywords?.$seen) return
    api.setSeen(email.id, true).then(refresh).catch(() => {})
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

  if (isLoading) return <p className="text-gray-500">Opening…</p>
  if (error) return <p className="text-red-600">{String(error)}</p>
  if (!email) return <p className="text-gray-500">This email no longer exists.</p>

  const external = (email.from ?? []).some((a) => !a.email.toLowerCase().endsWith('@' + OWN_DOMAIN))
  const files = (email.attachments ?? []).filter((a) => !isInlineImage(a))

  return (
    <>
      <MessageActions email={email} mailbox={mailbox} />

      {isSpam && (
        <div className="mb-4 rounded border border-red-300 bg-red-50 p-3 text-red-800">
          ⚠ <b>This email was marked as spam.</b> Don't click links, open attachments or reply. If you know the sender and
          expected this email, use <b>Not spam</b>. {TEXT.spamHelp}
        </div>
      )}
      {!isSpam && external && (
        <div className="mb-4 rounded border border-yellow-300 bg-yellow-50 p-3 text-yellow-900">
          ⚠ <b>External sender.</b> This email comes from outside the company. Be careful with links and attachments,
          especially if it asks for passwords, payments or urgent action.
        </div>
      )}

      <h1 className="mb-2 text-lg font-semibold">{email.subject || '(no subject)'}</h1>
      <div className="mb-4 space-y-0.5 text-gray-600">
        <div>From: {names(email.from)}</div>
        <div>To: {names(email.to)}</div>
        {email.cc && <div>Cc: {names(email.cc)}</div>}
        <div>{when(email.receivedAt)}</div>
      </div>

      {files.length > 0 && (
        <ul className="mb-4 flex flex-wrap gap-2">
          {files.map((a, i) => (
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

      {safe ? <SafeHtml html={safe.html} /> : <pre className="whitespace-pre-wrap font-sans">{bodyText(email)}</pre>}
    </>
  )
}
