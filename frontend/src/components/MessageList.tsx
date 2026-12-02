import { Clock, Mail, MailOpen, RefreshCw, Trash2 } from 'lucide-react'
import { useMemo } from 'react'
import { useNavigate } from 'react-router'
import { useEmails, useMailboxes, useMarkSeen, useRefreshMail } from '../hooks/useMail'
import { useMailApi } from '../hooks/useMailApi'
import { useMinDuration } from '../hooks/useMinDuration'
import { useNotice } from '../hooks/useNotice'
import type { EmailSummary, Mailbox } from '../types/mail'
import { folderSlug, label, roleId } from '../utils/format'
import EmailList from './EmailList'

// Keep equal to Stalwart: Settings > Storage > Data Retention > Auto-Expunge (default 30 days)
const RETENTION_DAYS = 30

const iconBtn = 'inline-flex h-8 w-8 items-center justify-center rounded-full text-gray-600 hover:bg-gray-100 hover:text-gray-900'

// Emails of one folder, with a header (name, unread, refresh) and quick actions
export default function MessageList({ mailbox, selectedId, className = '' }: { mailbox: Mailbox; selectedId?: string; className?: string }) {
  const { api } = useMailApi()
  const { data: mailboxes = [] } = useMailboxes()
  const { data, isLoading, isFetching, hasNextPage, isFetchingNextPage, fetchNextPage, refetch } = useEmails(mailbox.id)
  const refresh = useRefreshMail()
  const markSeen = useMarkSeen()
  const navigate = useNavigate()
  const { notify, fail } = useNotice()
  const slug = folderSlug(mailbox)
  const isSpam = mailbox.role === 'junk'
  const refreshing = useMinDuration(isFetching && !isLoading) // visible at least 0.6 s
  const autoDeletes = mailbox.role === 'trash' || mailbox.role === 'junk'

  // All loaded pages as one list (without duplicates if new mail shifted the pages)
  const emails = useMemo(() => {
    const seen = new Set<string>()
    return (data?.pages ?? []).flatMap((p) => p.list).filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)))
  }, [data])

  async function act(run: () => Promise<void>, message?: string, closeId?: string) {
    try {
      await run()
      refresh()
      if (message) notify(message)
      if (closeId && closeId === selectedId) navigate(`/mail/${slug}`)
    } catch (e) {
      fail(e)
    }
  }

  function remove(m: EmailSummary) {
    const trashId = roleId(mailboxes, 'trash')
    if (trashId && mailbox.id !== trashId) return act(() => api!.move(m.id, trashId), 'Moved to Deleted Items', m.id)
    if (!window.confirm('Delete this email permanently? This cannot be undone.')) return
    return act(() => api!.destroy(m.id), 'Deleted permanently', m.id)
  }

  async function emptyNow() {
    if (!window.confirm(`Permanently delete all ${mailbox.totalEmails} email(s) in ${label(mailbox)}? This cannot be undone.`)) return
    try {
      const n = await api!.emptyFolder(mailbox.id)
      refresh()
      notify(`${label(mailbox)} emptied (${n} deleted)`)
      if (selectedId) navigate(`/mail/${slug}`)
    } catch (e) {
      fail(e)
    }
  }

  const actionsFor = isSpam
    ? undefined // spam: open the email to use Not spam / Delete
    : (m: EmailSummary) => {
        const unread = !m.keywords?.$seen
        return (
          <>
            <button
              className={iconBtn}
              title={unread ? 'Mark as read' : 'Mark as unread'}
              onClick={() => act(() => markSeen(m.id, unread), unread ? 'Marked as read' : 'Marked as unread')}
            >
              {unread ? <MailOpen size={16} /> : <Mail size={16} />}
            </button>
            <button className={iconBtn} title="Delete" onClick={() => remove(m)}>
              <Trash2 size={16} />
            </button>
          </>
        )
      }

  return (
    <section className={`flex-col overflow-hidden border-r border-gray-100 ${className}`}>
      <div className="flex items-center justify-between gap-2 border-b border-gray-200 px-4 py-3">
        <div className="min-w-0">
          <h2 className="truncate text-base font-semibold">{label(mailbox)}</h2>
          <p className="text-xs text-gray-500">
            {mailbox.totalEmails} email{mailbox.totalEmails === 1 ? '' : 's'}
          </p>
        </div>
        <button className={iconBtn} title="Refresh" onClick={() => refetch()}>
          <RefreshCw size={18} className={refreshing ? 'animate-spin' : ''} />
        </button>
      </div>
      {/* Thin moving bar while the list refreshes */}
      <div className="relative h-0.5 overflow-hidden bg-transparent">
        {refreshing && <div className="absolute inset-y-0 left-0 w-1/4 animate-progress rounded-full bg-brand-600" />}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto bg-gray-50 pb-2">
        {autoDeletes && (
          <div className="mx-2 mt-2 flex animate-fade-in items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <Clock size={14} className="shrink-0" />
            <span className="flex-1">Emails here are deleted permanently after {RETENTION_DAYS} days.</span>
            {mailbox.totalEmails > 0 && (
              <button className="shrink-0 rounded-full px-2 py-1 font-medium text-amber-900 hover:bg-amber-100" onClick={emptyNow}>
                Empty now
              </button>
            )}
          </div>
        )}
        <EmailList
          emails={emails}
          isLoading={isLoading}
          selectedId={selectedId}
          hrefFor={(id) => `/mail/${slug}/${id}`}
          actionsFor={actionsFor}
          empty="No emails in this folder."
          hasMore={hasNextPage}
          loadingMore={isFetchingNextPage}
          onLoadMore={fetchNextPage}
        />
      </div>
    </section>
  )
}
