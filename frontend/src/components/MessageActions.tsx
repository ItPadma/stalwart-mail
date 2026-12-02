import { Check, Forward, Mail, Reply, ReplyAll, ShieldAlert, Trash2, type LucideIcon } from 'lucide-react'
import { useNavigate } from 'react-router'
import { useMailboxes, useRefreshMail } from '../hooks/useMail'
import { useMailApi } from '../hooks/useMailApi'
import { useNotice } from '../hooks/useNotice'
import type { EmailFull, Mailbox } from '../types/mail'
import { folderSlug, label, roleId } from '../utils/format'

// Button with icon; the text hides on phones (icon stays, title gives the name)
function Btn({ icon: Icon, text, onClick, primary }: { icon: LucideIcon; text: string; onClick: () => void; primary?: boolean }) {
  return (
    <button
      title={text}
      onClick={onClick}
      className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 ${primary ? 'border-brand-800 bg-brand-800 text-white hover:bg-brand-900' : 'hover:bg-gray-100'}`}
    >
      <Icon size={16} />
      <span className="hidden sm:inline">{text}</span>
    </button>
  )
}

export default function MessageActions({ email, mailbox, backTo }: { email: EmailFull; mailbox: Mailbox; backTo?: string }) {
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
      navigate(backTo ?? `/mail/${slug}`)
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
        {inbox && <Btn icon={Check} text="Not spam" primary onClick={() => run(() => api!.move(email.id, inbox.id), 'Moved to Inbox (not spam)')} />}
        <Btn icon={Trash2} text="Delete" onClick={remove} />
      </div>
    )
  }

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <Btn icon={Reply} text="Reply" primary onClick={() => compose('reply')} />
      <Btn icon={ReplyAll} text="Reply all" onClick={() => compose('replyAll')} />
      <Btn icon={Forward} text="Forward" onClick={() => compose('forward')} />
      <span className="mx-1 hidden h-6 border-l sm:inline" />
      <Btn icon={Trash2} text="Delete" onClick={remove} />
      <Btn icon={Mail} text="Mark unread" onClick={() => run(() => api!.setSeen(email.id, false), 'Marked as unread')} />
      {junk && <Btn icon={ShieldAlert} text="Spam" onClick={() => moveTo(junk)} />}
      <select
        className="rounded-lg border px-2 py-1.5"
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
