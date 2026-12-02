import { Inbox, Loader2, Paperclip } from 'lucide-react'
import { Fragment, useEffect, useRef, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { EmailSummary } from '../types/mail'
import { dateGroup, firstName, shortDate } from '../utils/format'
import Avatar from './Avatar'

type Props = {
  emails: EmailSummary[]
  isLoading: boolean
  selectedId?: string
  hrefFor: (id: string) => string
  folderNameFor?: (m: EmailSummary) => string | undefined // search: show which folder
  actionsFor?: (m: EmailSummary) => ReactNode // quick actions shown on hover (laptop)
  empty: string
  hasMore?: boolean
  loadingMore?: boolean
  onLoadMore?: () => void
}

const SHIMMER = 'animate-shimmer bg-[linear-gradient(90deg,#f3f4f6_25%,#e5e7eb_45%,#f3f4f6_65%)] bg-[length:400%_100%]'

// The list of emails (used by folders and search), grouped by date
export default function EmailList(p: Props) {
  const { emails, isLoading, selectedId, hrefFor, folderNameFor, actionsFor, empty, hasMore, loadingMore, onLoadMore } = p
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
      <div className="flex animate-fade-in flex-col items-center gap-2 p-10 text-gray-400">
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
        const who = firstName(m.from)
        const folder = folderNameFor?.(m)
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
                <Avatar name={who} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className={`truncate ${unread ? 'font-semibold text-gray-900' : 'text-gray-600'}`}>{who}</span>
                    <span className={`shrink-0 text-xs ${unread ? 'font-semibold text-brand-800' : 'text-gray-500'}`}>{shortDate(m.receivedAt)}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    {unread && <span className="h-2 w-2 shrink-0 rounded-full bg-brand-600" aria-label="Unread" />}
                    <span className={`truncate ${unread ? 'font-semibold text-gray-900' : 'text-gray-700'}`}>{m.subject || '(no subject)'}</span>
                    {m.hasAttachment && <Paperclip size={14} className="shrink-0 text-gray-500" />}
                  </div>
                  <div className="flex items-center gap-2">
                    {folder && <span className="shrink-0 rounded-full bg-gray-100 px-2 text-xs text-gray-600">{folder}</span>}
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
