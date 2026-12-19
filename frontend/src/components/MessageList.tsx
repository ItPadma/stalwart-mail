import { Archive, Check, CheckSquare, Clock, Folder, Mail, MailOpen, MoreVertical, RefreshCw, ShieldAlert, Square, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { useEmails, useMailboxes, useMarkSeen, useRefreshMail } from '../hooks/useMail'
import { useMailApi } from '../hooks/useMailApi'
import { basePath, useAccountId } from '../hooks/useAccount'
import { useConfirm } from '../hooks/useConfirm'
import { useMinDuration } from '../hooks/useMinDuration'
import { useNotice } from '../hooks/useNotice'
import type { EmailSummary, Mailbox } from '../types/mail'
import { folderSlug, label, roleId } from '../utils/format'
import EmailList from './EmailList'
import Menu, { type MenuItem } from './Menu'

// Keep equal to Stalwart: Settings > Storage > Data Retention > Auto-Expunge (default 30 days)
const RETENTION_DAYS = 30

const iconBtn = 'inline-flex h-8 w-8 items-center justify-center rounded-full text-gray-600 hover:bg-gray-100 hover:text-gray-900'

// Emails of one folder, with a header (name, unread, refresh) and quick actions
export default function MessageList({ mailbox, selectedId, className = '' }: { mailbox: Mailbox; selectedId?: string; className?: string }) {
  const { api } = useMailApi()
  const accountId = useAccountId()
  const base = basePath(accountId)
  const { data: mailboxes = [] } = useMailboxes()
  const { data, isLoading, isFetching, hasNextPage, isFetchingNextPage, fetchNextPage, refetch } = useEmails(mailbox.id)
  const refresh = useRefreshMail()
  const markSeen = useMarkSeen()
  const navigate = useNavigate()
  const { notify, fail } = useNotice()
  const confirm = useConfirm()
  const slug = folderSlug(mailbox)
  const isSpam = mailbox.role === 'junk'
  const refreshing = useMinDuration(isFetching && !isLoading) // visible at least 0.6 s
  const autoDeletes = mailbox.role === 'trash' || mailbox.role === 'junk'

  // All loaded pages as one list (without duplicates if new mail shifted the pages)
  const emails = useMemo(() => {
    const seen = new Set<string>()
    return (data?.pages ?? []).flatMap((p) => p.list).filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)))
  }, [data])

  const [selection, setSelection] = useState<{ folderId: string; ids: Set<string> }>(() => ({ folderId: mailbox.id, ids: new Set() }))
  const [busy, setBusy] = useState(false)

  const clearSelection = useCallback(() => setSelection({ folderId: mailbox.id, ids: new Set() }), [mailbox.id])

  const loadedIds = useMemo(() => new Set(emails.map((m) => m.id)), [emails])
  const activeChecked = useMemo(() => {
    const s = new Set<string>()
    if (selection.folderId !== mailbox.id) return s
    for (const id of selection.ids) if (loadedIds.has(id)) s.add(id)
    return s
  }, [selection, mailbox.id, loadedIds])

  // Clear selection on Escape
  useEffect(() => {
    if (activeChecked.size === 0) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') clearSelection()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [activeChecked.size, clearSelection])

  const selectedEmails = useMemo(() => emails.filter((m) => activeChecked.has(m.id)), [emails, activeChecked])
  const allChecked = emails.length > 0 && activeChecked.size === emails.length
  const anyUnread = selectedEmails.some((m) => !m.keywords?.$seen)

  const toggleCheck = useCallback(
    (id: string) => {
      setSelection((prev) => {
        const next = prev.folderId === mailbox.id ? new Set(prev.ids) : new Set<string>()
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return { folderId: mailbox.id, ids: next }
      })
    },
    [mailbox.id],
  )

  function toggleAll() {
    setSelection({ folderId: mailbox.id, ids: allChecked ? new Set() : new Set(emails.map((m) => m.id)) })
  }

  async function act(run: () => Promise<void>, message?: string, closeId?: string) {
    try {
      await run()
      refresh()
      if (message) notify(message)
      if (closeId && closeId === selectedId) navigate(`${base}/${slug}`)
    } catch (e) {
      fail(e)
    }
  }

  async function bulkAct(run: (ids: string[]) => Promise<void>, message: string, removesFromFolder = false) {
    const ids = [...activeChecked]
    if (ids.length === 0 || busy) return
    setBusy(true)
    try {
      await run(ids)
      clearSelection()
      refresh()
      notify(message)
      if (removesFromFolder && selectedId && activeChecked.has(selectedId)) navigate(`${base}/${slug}`)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  async function bulkRemove() {
    const n = activeChecked.size
    if (n === 0) return
    const trashId = roleId(mailboxes, 'trash')
    if (trashId && mailbox.id !== trashId && !isSpam) {
      const ok = await confirm({
        title: `Move ${n} email${n === 1 ? '' : 's'} to Trash?`,
        message: 'You can still find them in Trash. They are deleted permanently after 30 days.',
        confirmText: 'Move to Trash',
      })
      if (ok) await bulkAct((ids) => api!.moveMany(ids, trashId), `Moved ${n} email${n === 1 ? '' : 's'} to Trash`, true)
      return
    }
    const ok = await confirm({
      title: `Delete ${n} email${n === 1 ? '' : 's'} permanently?`,
      message: `${n === 1 ? 'This email' : `These ${n} emails`} will be deleted for good. This cannot be undone.`,
      confirmText: 'Delete',
      danger: true,
    })
    if (ok) await bulkAct((ids) => api!.destroyMany(ids), `Deleted ${n} email${n === 1 ? '' : 's'} permanently`, true)
  }

  async function remove(m: EmailSummary) {
    const trashId = roleId(mailboxes, 'trash')
    if (trashId && mailbox.id !== trashId) {
      const ok = await confirm({
        title: 'Move to Trash?',
        message: 'You can still find it in Trash. It is deleted permanently after 30 days.',
        confirmText: 'Move to Trash',
      })
      if (ok) await act(() => api!.move(m.id, trashId), 'Moved to Trash', m.id)
      return
    }
    const ok = await confirm({ title: 'Delete permanently?', message: 'This email will be deleted for good. This cannot be undone.', confirmText: 'Delete', danger: true })
    if (ok) await act(() => api!.destroy(m.id), 'Deleted permanently', m.id)
  }

  async function emptyNow() {
    const ok = await confirm({
      title: `Empty ${label(mailbox)}?`,
      message: `All ${mailbox.totalEmails} email(s) in ${label(mailbox)} will be deleted for good. This cannot be undone.`,
      confirmText: 'Empty now',
      danger: true,
    })
    if (!ok) return
    try {
      const n = await api!.emptyFolder(mailbox.id)
      refresh()
      notify(`${label(mailbox)} emptied (${n} deleted)`)
      if (selectedId) navigate(`${base}/${slug}`)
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

  const inboxId = roleId(mailboxes, 'inbox')
  const archiveId = roleId(mailboxes, 'archive')
  const junkId = roleId(mailboxes, 'junk')
  const bulkCount = activeChecked.size
  const bulkMoreItems: MenuItem[] = [
    ...(junkId && !isSpam
      ? [
          {
            label: 'Report spam',
            icon: <ShieldAlert size={18} />,
            onClick: () => bulkAct((ids) => api!.moveMany(ids, junkId), `Moved ${bulkCount} email${bulkCount === 1 ? '' : 's'} to Spam`, true),
          },
        ]
      : []),
    { header: 'Move to' },
    ...mailboxes
      .filter((m) => m.id !== mailbox.id && m.role !== 'junk')
      .map((m) => ({
        label: label(m),
        icon: <Folder size={18} />,
        onClick: () => bulkAct((ids) => api!.moveMany(ids, m.id), `Moved ${bulkCount} email${bulkCount === 1 ? '' : 's'} to ${label(m)}`, true),
      })),
  ]

  return (
    <section className={`flex-col overflow-hidden border-r border-gray-100 ${className}`}>
      {bulkCount > 0 ? (
        <div className="flex items-center justify-between gap-1 border-b border-brand-200 bg-brand-50 px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-1">
            <button
              className={iconBtn}
              title="Clear selection (Esc)"
              aria-label="Clear selection"
              disabled={busy}
              onClick={clearSelection}
            >
              <X size={18} />
            </button>
            <button
              className={iconBtn}
              title={allChecked ? 'Deselect all' : 'Select all loaded'}
              aria-label={allChecked ? 'Deselect all' : 'Select all loaded'}
              disabled={busy}
              onClick={toggleAll}
            >
              {allChecked ? <CheckSquare size={18} className="text-brand-800" /> : <Square size={18} />}
            </button>
            <span className="truncate pl-1 text-sm font-semibold text-brand-900">{bulkCount} selected</span>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            {isSpam ? (
              <>
                {inboxId && (
                  <button
                    className={iconBtn}
                    title="Not spam"
                    aria-label="Not spam"
                    disabled={busy}
                    onClick={() => bulkAct((ids) => api!.moveMany(ids, inboxId), `Moved ${bulkCount} email${bulkCount === 1 ? '' : 's'} to Inbox`, true)}
                  >
                    <Check size={18} />
                  </button>
                )}
                <button className={iconBtn} title="Delete permanently" aria-label="Delete permanently" disabled={busy} onClick={bulkRemove}>
                  <Trash2 size={18} />
                </button>
              </>
            ) : (
              <>
                {archiveId && mailbox.id !== archiveId && (
                  <button
                    className={iconBtn}
                    title="Archive"
                    aria-label="Archive"
                    disabled={busy}
                    onClick={() => bulkAct((ids) => api!.moveMany(ids, archiveId), `Archived ${bulkCount} email${bulkCount === 1 ? '' : 's'}`, true)}
                  >
                    <Archive size={18} />
                  </button>
                )}
                <button
                  className={iconBtn}
                  title={mailbox.role === 'trash' ? 'Delete permanently' : 'Delete'}
                  aria-label={mailbox.role === 'trash' ? 'Delete permanently' : 'Delete'}
                  disabled={busy}
                  onClick={bulkRemove}
                >
                  <Trash2 size={18} />
                </button>
                <button
                  className={iconBtn}
                  title={anyUnread ? 'Mark as read' : 'Mark as unread'}
                  aria-label={anyUnread ? 'Mark as read' : 'Mark as unread'}
                  disabled={busy}
                  onClick={() =>
                    bulkAct(
                      (ids) => api!.setSeenMany(ids, anyUnread),
                      anyUnread
                        ? `Marked ${bulkCount} email${bulkCount === 1 ? '' : 's'} as read`
                        : `Marked ${bulkCount} email${bulkCount === 1 ? '' : 's'} as unread`,
                    )
                  }
                >
                  {anyUnread ? <MailOpen size={18} /> : <Mail size={18} />}
                </button>
                <Menu trigger={<MoreVertical size={18} />} title="More actions" items={bulkMoreItems} />
              </>
            )}
          </div>
        </div>
      ) : (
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
      )}
      {/* Thin moving bar while the list refreshes */}
      <div className="relative h-0.5 overflow-hidden bg-transparent">
        {(refreshing || busy) && <div className="absolute inset-y-0 left-0 w-1/4 animate-progress rounded-full bg-brand-600" />}
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-gray-50 pb-2">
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
          checkedIds={activeChecked}
          onToggleCheck={toggleCheck}
          hrefFor={(id) => (mailbox.role === 'drafts' ? `/compose?draft=${id}&back=${slug}${accountId ? `&account=${accountId}` : ''}` : `${base}/${slug}/${id}`)}
          showRecipients={mailbox.role === 'sent' || mailbox.role === 'drafts'}
          actionsFor={actionsFor}
          empty={mailbox.role === 'drafts' ? 'No drafts. Emails you start writing are saved here automatically.' : 'No emails in this folder.'}
          hasMore={hasNextPage}
          loadingMore={isFetchingNextPage}
          onLoadMore={fetchNextPage}
        />
      </div>
    </section>
  )
}
