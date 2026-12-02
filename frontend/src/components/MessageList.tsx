import { Link } from 'react-router'
import { useEmails } from '../hooks/useMail'
import type { Mailbox } from '../types/mail'
import { folderSlug, names, when } from '../utils/format'

export default function MessageList({ mailbox, selectedId }: { mailbox: Mailbox; selectedId?: string }) {
  const { data: emails = [], isLoading } = useEmails(mailbox.id)
  const slug = folderSlug(mailbox)

  return (
    <section className="w-96 shrink-0 overflow-y-auto border-r">
      {isLoading && <p className="p-4 text-gray-500">Loading…</p>}
      {!isLoading && emails.length === 0 && <p className="p-4 text-gray-500">No emails in this folder.</p>}
      {emails.map((m) => {
        const unread = !m.keywords?.$seen
        return (
          <Link
            key={m.id}
            to={`/mail/${slug}/${m.id}`}
            className={`block border-b px-4 py-3 hover:bg-gray-50 ${selectedId === m.id ? 'bg-blue-50' : ''}`}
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
          </Link>
        )
      })}
    </section>
  )
}
