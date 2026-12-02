import { Inbox, Paperclip } from 'lucide-react'
import { Link } from 'react-router'
import { useEmails } from '../hooks/useMail'
import type { Mailbox } from '../types/mail'
import { firstName, folderSlug, shortDate } from '../utils/format'
import Avatar from './Avatar'

export default function MessageList({ mailbox, selectedId, className = '' }: { mailbox: Mailbox; selectedId?: string; className?: string }) {
  const { data: emails = [], isLoading } = useEmails(mailbox.id)
  const slug = folderSlug(mailbox)

  return (
    <section className={`overflow-y-auto border-r ${className}`}>
      {isLoading &&
        Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="flex animate-pulse gap-3 border-b px-4 py-3">
            <div className="h-10 w-10 rounded-full bg-gray-200" />
            <div className="flex-1 space-y-2">
              <div className="h-3 w-1/2 rounded bg-gray-200" />
              <div className="h-3 w-3/4 rounded bg-gray-200" />
            </div>
          </div>
        ))}

      {!isLoading && emails.length === 0 && (
        <div className="flex flex-col items-center gap-2 p-10 text-gray-400">
          <Inbox size={40} />
          <p>No emails in this folder.</p>
        </div>
      )}

      {emails.map((m) => {
        const unread = !m.keywords?.$seen
        const who = firstName(m.from)
        return (
          <Link
            key={m.id}
            to={`/mail/${slug}/${m.id}`}
            className={`flex gap-3 border-b px-4 py-3 ${selectedId === m.id ? 'bg-brand-50' : 'hover:bg-gray-50'}`}
          >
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
              <div className="truncate text-gray-500">{m.preview}</div>
            </div>
          </Link>
        )
      })}
    </section>
  )
}
