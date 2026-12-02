import { Inbox, Paperclip } from 'lucide-react'
import { Link } from 'react-router'
import type { EmailSummary } from '../types/mail'
import { firstName, shortDate } from '../utils/format'
import Avatar from './Avatar'

type Props = {
  emails: EmailSummary[]
  isLoading: boolean
  selectedId?: string
  hrefFor: (id: string) => string
  folderNameFor?: (m: EmailSummary) => string | undefined // search: show which folder
  empty: string
}

// The list of emails (used by folders and search)
export default function EmailList({ emails, isLoading, selectedId, hrefFor, folderNameFor, empty }: Props) {
  if (isLoading) {
    return (
      <>
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="flex animate-pulse gap-3 border-b px-4 py-3">
            <div className="h-10 w-10 rounded-full bg-gray-200" />
            <div className="flex-1 space-y-2">
              <div className="h-3 w-1/2 rounded bg-gray-200" />
              <div className="h-3 w-3/4 rounded bg-gray-200" />
            </div>
          </div>
        ))}
      </>
    )
  }

  if (emails.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 p-10 text-gray-400">
        <Inbox size={40} />
        <p>{empty}</p>
      </div>
    )
  }

  return (
    <>
      {emails.map((m) => {
        const unread = !m.keywords?.$seen
        const who = firstName(m.from)
        const folder = folderNameFor?.(m)
        return (
          <Link key={m.id} to={hrefFor(m.id)} className={`flex gap-3 border-b px-4 py-3 ${selectedId === m.id ? 'bg-brand-50' : 'hover:bg-gray-50'}`}>
            <Avatar name={who} />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className={`truncate ${unread ? 'font-semibold text-gray-900' : 'text-gray-700'}`}>{who}</span>
                <span className={`shrink-0 text-xs ${unread ? 'font-semibold text-brand-800' : 'text-gray-500'}`}>{shortDate(m.receivedAt)}</span>
              </div>
              <div className="flex items-center gap-1">
                {unread && <span className="h-2 w-2 shrink-0 rounded-full bg-brand-600" aria-label="Unread" />}
                <span className={`truncate ${unread ? 'font-semibold text-gray-900' : 'text-gray-800'}`}>{m.subject || '(no subject)'}</span>
                {m.hasAttachment && <Paperclip size={14} className="shrink-0 text-gray-500" />}
              </div>
              <div className="flex items-center gap-2">
                {folder && <span className="shrink-0 rounded bg-gray-100 px-1.5 text-xs text-gray-600">{folder}</span>}
                <span className="truncate text-gray-500">{m.preview}</span>
              </div>
            </div>
          </Link>
        )
      })}
    </>
  )
}
