import { Archive, FileText, Folder, Inbox, Loader2, Paperclip, Send, ShieldAlert, Trash2, type LucideIcon } from 'lucide-react'
import { Fragment, useEffect, useRef, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { EmailSummary, Mailbox } from '../types/mail'
import { dateGroup, firstName, label, shortDate } from '../utils/format'
import Avatar from './Avatar'

type Props = {
  emails: EmailSummary[]
  isLoading: boolean
  selectedId?: string
  hrefFor: (id: string) => string
  folderFor?: (m: EmailSummary) => Mailbox | undefined // search: show which folder the email is in
  showRecipients?: boolean // Sent and Drafts: show "To: …" instead of the sender
  actionsFor?: (m: EmailSummary) => ReactNode // quick actions shown on hover (laptop)
  empty: string
  hasMore?: boolean
  loadingMore?: boolean
  onLoadMore?: () => void
}

const SHIMMER = 'animate-shimmer bg-[linear-gradient(90deg,#f3f4f6_25%,#e5e7eb_45%,#f3f4f6_65%)] bg-[length:400%_100%]'

// The list of emails (used by folders and search), grouped by date
export default function EmailList(p: Props) {
  const { emails, isLoading, selectedId, hrefFor, folderFor, showRecipients, actionsFor, empty, hasMore, loadingMore, onLoadMore } = p
  const sentinel = useRef<HTMLDivElement>(null)

  // Endless scrolling: load the next page when the bottom becomes visible
  useEffect(() => {
    const el = sentinel.current
    if (!el || !hasMore || !onLoadMore) return
    const obs = new IntersectionObserver((entries) => entries[0].isIntersecting && !loadingMore && onLoadMore(), { rootMargin: '200px' })
    obs.observe(el)
    return () => obs.disconnect()
  }, [hasMore, loadingMore, onLoadMore])

  if (isLoading) {
    return (
      <>
        {Array.from({ length: 7 }).map((_, i) => (
          <div key={i} className="mx-2 my-1.5 flex gap-3 rounded-xl bg-white px-3 py-3" style={{ animationDelay: `${i * 60}ms` }}>
            <div className={`h-10 w-10 shrink-0 rounded-full ${SHIMMER}`} />
            <div className="flex-1 space-y-2 py-1">
              <div className={`h-3 w-1/2 rounded ${SHIMMER}`} />
              <div className={`h-3 w-3/4 rounded ${SHIMMER}`} />
              <div className={`h-3 w-2/3 rounded ${SHIMMER}`} />
            </div>
          </div>
        ))}
      </>
    )
  }

  if (emails.length === 0) {
    return (
      <div className="flex flex-1 animate-fade-in flex-col items-center justify-center gap-2 p-10 text-center text-gray-400">
        <Inbox size={40} />
        <p>{empty}</p>
      </div>
    )
  }

  let lastGroup = ''
  return (
    <>
      {emails.map((m, index) => {
        const unread = !m.keywords?.$seen
        const selected = selectedId === m.id
        const who = showRecipients ? (m.to?.length ? `To: ${firstName(m.to)}${m.to.length > 1 ? ` +${m.to.length - 1}` : ''}` : '(no recipient)') : firstName(m.from)
        const folder = folderFor?.(m)
        const group = dateGroup(m.receivedAt)
        const showGroup = group !== lastGroup
        lastGroup = group
        return (
          <Fragment key={m.id}>
            {showGroup && (
              <div className="sticky top-0 z-[1] bg-gray-50/95 px-4 pb-1 pt-3 text-xs font-medium text-gray-500 backdrop-blur">
                {group}
              </div>
            )}
            <div className="group relative animate-fade-up" style={{ animationDelay: `${Math.min(index, 12) * 30}ms` }}>
              <Link
                to={hrefFor(m.id)}
                className={`mx-2 my-1.5 flex gap-3 rounded-xl px-3 py-3 transition-colors ${
                  selected
                    ? 'bg-brand-50 shadow-sm ring-1 ring-brand-200'
                    : unread
                      ? 'bg-white shadow-sm ring-1 ring-black/5 hover:ring-brand-200'
                      : 'bg-gray-100/80 text-gray-600 hover:bg-white hover:shadow-sm'
                }`}
              >
                <Avatar name={showRecipients ? firstName(m.to ?? null) : who} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className={`truncate ${unread ? 'font-semibold text-gray-900' : 'text-gray-600'}`}>{who}</span>
                      {folder && <FolderChip mailbox={folder} />}
                    </span>
                    <span className={`shrink-0 text-xs ${unread ? 'font-semibold text-brand-800' : 'text-gray-500'}`}>{shortDate(m.receivedAt)}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    {unread && <span className="h-2 w-2 shrink-0 rounded-full bg-brand-600" aria-label="Unread" />}
                    <span className={`truncate ${unread ? 'font-semibold text-gray-900' : 'text-gray-700'}`}>{m.subject || '(no subject)'}</span>
                    {m.hasAttachment && <Paperclip size={14} className="shrink-0 text-gray-500" />}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="truncate text-gray-500">{m.preview}</span>
                  </div>
                </div>
              </Link>
              {actionsFor && (
                <div className="absolute right-5 top-3.5 hidden items-center gap-0.5 rounded-full bg-white p-0.5 shadow-md ring-1 ring-black/5 md:group-hover:flex">
                  {actionsFor(m)}
                </div>
              )}
            </div>
          </Fragment>
        )
      })}

      {hasMore && (
        <div ref={sentinel} className="flex items-center justify-center gap-2 p-4 text-gray-500">
          <Loader2 size={16} className="animate-spin" /> Loading more…
        </div>
      )}
    </>
  )
}

// Small coloured label: where this email is (used in search results)
const CHIP: Record<string, { icon: LucideIcon; style: string }> = {
  inbox: { icon: Inbox, style: 'bg-brand-50 text-brand-800' },
  sent: { icon: Send, style: 'bg-sky-50 text-sky-800' },
  drafts: { icon: FileText, style: 'bg-gray-100 text-gray-700' },
  archive: { icon: Archive, style: 'bg-gray-100 text-gray-700' },
  junk: { icon: ShieldAlert, style: 'bg-amber-50 text-amber-800' },
  trash: { icon: Trash2, style: 'bg-red-50 text-red-700' },
}

export function FolderChip({ mailbox }: { mailbox: Mailbox }) {
  const c = (mailbox.role && CHIP[mailbox.role]) || { icon: Folder, style: 'bg-gray-100 text-gray-700' }
  const Icon = c.icon
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${c.style}`}>
      <Icon size={12} /> {label(mailbox)}
    </span>
  )
}
