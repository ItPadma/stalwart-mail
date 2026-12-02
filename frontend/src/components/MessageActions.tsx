import { useNavigate } from 'react-router'
import { useMailboxes, useRefreshMail } from '../hooks/useMail'
import { useMailApi } from '../hooks/useMailApi'
import { useNotice } from '../hooks/useNotice'
import type { EmailFull, Mailbox } from '../types/mail'
import { folderSlug, label, roleId } from '../utils/format'

const btn = 'rounded border px-3 py-1 hover:bg-gray-100'

export default function MessageActions({ email, mailbox }: { email: EmailFull; mailbox: Mailbox }) {
  const { api } = useMailApi()
  const { data: mailboxes = [] } = useMailboxes()
  const refresh = useRefreshMail()
  const navigate = useNavigate()
  const { notify, fail } = useNotice()
  const slug = folderSlug(mailbox)
  const isSpam = mailbox.role === 'junk'

  // Run an action, then refresh lists and go back to the folder
  async function run(action: () => Promise<void>, message: string) {
    try {
      await action()
      refresh()
      notify(message)
      navigate(`/mail/${slug}`)
    } catch (e) {
      fail(e)
    }
  }

  const moveTo = (target: Mailbox) => run(() => api!.move(email.id, target.id), `Moved to ${label(target)}`)
  const inbox = mailboxes.find((m) => m.role === 'inbox')
  const junk = mailboxes.find((m) => m.role === 'junk')

  function remove() {
    const trashId = roleId(mailboxes, 'trash')
    if (trashId && mailbox.id !== trashId) return run(() => api!.move(email.id, trashId), 'Moved to Deleted Items')
    if (!window.confirm('Delete this email permanently? This cannot be undone.')) return
    return run(() => api!.destroy(email.id), 'Deleted permanently')
  }

  const compose = (mode: string) => navigate(`/compose?mode=${mode}&id=${email.id}&back=${slug}`)

  if (isSpam) {
    // Spam: only safe actions
    return (
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {inbox && (
          <button className={btn} onClick={() => run(() => api!.move(email.id, inbox.id), 'Moved to Inbox (not spam)')}>
            ✔ Not spam
          </button>
        )}
        <button className={btn} onClick={remove}>🗑 Delete</button>
      </div>
    )
  }

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <button className={btn} onClick={() => compose('reply')}>↩ Reply</button>
      <button className={btn} onClick={() => compose('replyAll')}>↩↩ Reply all</button>
      <button className={btn} onClick={() => compose('forward')}>➜ Forward</button>
      <span className="mx-1 border-l" />
      <button className={btn} onClick={remove}>🗑 Delete</button>
      <button className={btn} onClick={() => run(() => api!.setSeen(email.id, false), 'Marked as unread')}>✉ Mark unread</button>
      {junk && <button className={btn} onClick={() => moveTo(junk)}>⚠ Spam</button>}
      <select
        className="rounded border px-2 py-1"
        value=""
        onChange={(e) => {
          const target = mailboxes.find((m) => m.id === e.target.value)
          if (target) moveTo(target)
        }}
      >
        <option value="">Move to…</option>
        {mailboxes
          .filter((m) => m.id !== mailbox.id && m.role !== 'junk') // Spam has its own button
          .map((m) => (
            <option key={m.id} value={m.id}>
              {label(m)}
            </option>
          ))}
      </select>
    </div>
  )
}
