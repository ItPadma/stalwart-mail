import { useParams, useSearchParams } from 'react-router'
import AppLayout from '../components/AppLayout'
import EmailList, { FolderChip } from '../components/EmailList'
import MessageView from '../components/MessageView'
import { LIMITS } from '../config'
import { useMailboxes, useSearch } from '../hooks/useMail'
import type { EmailSummary } from '../types/mail'
import { parseSearch } from '../utils/search'

// /search?q=…            -> results from all folders
// /search/:emailId?q=…   -> results + open email
export default function SearchPage() {
  const { emailId } = useParams()
  const [params] = useSearchParams()
  const q = params.get('q') ?? ''
  const qs = `?q=${encodeURIComponent(q)}`
  const valid = parseSearch(q) !== null

  const { data: results = [], isLoading, error } = useSearch(q)
  const { data: mailboxes = [] } = useMailboxes()
  const mailboxOf = (m: EmailSummary) => mailboxes.find((b) => m.mailboxIds?.[b.id])
  const selected = results.find((r) => r.id === emailId)
  const selectedBox = selected ? mailboxOf(selected) : undefined

  const summary = !valid
    ? 'Type something to search.'
    : isLoading
      ? 'Searching…'
      : `${results.length}${results.length >= LIMITS.listSize ? '+' : ''} result(s) for “${q}”`

  return (
    <AppLayout>
      <section className={`w-full shrink-0 overflow-y-auto border-r border-gray-100 bg-gray-50 md:w-80 xl:w-96 ${emailId ? 'hidden md:block' : 'block'}`}>
        <div className="border-b border-gray-200 bg-white px-4 py-3 text-gray-600">{summary}</div>
        {error && <p className="p-4 text-red-600">{String(error)}</p>}
        {valid && (
          <EmailList
            emails={results}
            isLoading={isLoading}
            selectedId={emailId}
            hrefFor={(id) => {
              const hit = results.find((r) => r.id === id)
              const box = hit && mailboxOf(hit)
              return box?.role === 'drafts' ? `/compose?draft=${id}&back=drafts` : `/search/${id}${qs}`
            }}
            folderFor={mailboxOf}
            empty="No emails found. Try fewer or different words."
          />
        )}
      </section>

      <article className={`min-w-0 flex-1 overflow-y-auto p-4 md:p-6 ${emailId ? 'block' : 'hidden md:block'}`}>
        {emailId && selectedBox ? (
          <>
            <div className="mb-3 flex items-center gap-2 text-sm text-gray-500">
              In <FolderChip mailbox={selectedBox} />
            </div>
            <MessageView key={emailId} id={emailId} mailbox={selectedBox} backTo={`/search${qs}`} backLabel="results" />
          </>
        ) : (
          <div className="flex h-full flex-col items-center justify-center text-center text-gray-400">
            <p>Select a result to read it.</p>
            <p className="mt-4 text-xs">
              Tips: <code>from:budi</code> · <code>to:sari</code> · <code>subject:"monthly report"</code> · <code>has:attachment</code> ·{' '}
              <code>is:unread</code>
            </p>
          </div>
        )}
      </article>
    </AppLayout>
  )
}
