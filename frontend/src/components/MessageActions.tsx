import { ArrowLeft, Check, Folder, Forward, Mail, MailOpen, MoreVertical, Reply, ReplyAll, ShieldAlert, Trash2, type LucideIcon } from 'lucide-react'
import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router'
import { useMailboxes, useMarkSeen, useRefreshMail } from '../hooks/useMail'
import { useMailApi } from '../hooks/useMailApi'
import { useConfirm } from '../hooks/useConfirm'
import { basePath, useAccountId } from '../hooks/useAccount'
import { useMobileBar } from '../hooks/useMobileBar'
import { useNotice } from '../hooks/useNotice'
import type { EmailFull, Mailbox } from '../types/mail'
import { folderSlug, label, roleId } from '../utils/format'
import Menu, { type MenuItem } from './Menu'

type Props = { email: EmailFull; mailbox: Mailbox; backTo?: string; backLabel?: string }

// Round icon button (big tap target on phones); text shows on large screens when wanted
function IconBtn({ icon: Icon, text, onClick, showText, onDark }: { icon: LucideIcon; text: string; onClick: () => void; showText?: boolean; onDark?: boolean }) {
  return (
    <button
      title={text}
      aria-label={text}
      onClick={onClick}
      className={`inline-flex h-10 items-center justify-center gap-2 rounded-full ${onDark ? 'text-white hover:bg-white/15' : 'text-gray-700 hover:bg-gray-100'} ${showText ? 'px-3 lg:px-4' : 'w-10'}`}
    >
      <Icon size={20} />
      {showText && <span className="hidden lg:inline">{text}</span>}
    </button>
  )
}

function useComposeLink(email: EmailFull, mailbox: Mailbox) {
  const navigate = useNavigate()
  const accountId = useAccountId()
  const account = accountId ? `&account=${accountId}` : '' // reply from a shared mailbox = reply as that mailbox
  return (mode: string) => navigate(`/compose?mode=${mode}&id=${email.id}&back=${folderSlug(mailbox)}${account}`)
}

// Top bar of an opened email (like Gmail): back, then delete / read-unread / more
export default function MessageToolbar({ email, mailbox, backTo, backLabel }: Props) {
  const { api } = useMailApi()
  const { data: mailboxes = [] } = useMailboxes()
  const refresh = useRefreshMail()
  const markSeen = useMarkSeen()
  const navigate = useNavigate()
  const compose = useComposeLink(email, mailbox)
  const { notify, fail } = useNotice()
  const confirm = useConfirm()
  const accountId = useAccountId()
  const back = backTo ?? `${basePath(accountId)}/${folderSlug(mailbox)}`
  const isSpam = mailbox.role === 'junk'
  const unread = !email.keywords?.$seen

  // Actions that remove the email from this folder: then go back to the list
  async function leaveWith(action: () => Promise<void>, message: string) {
    try {
      await action()
      refresh()
      notify(message)
      navigate(back)
    } catch (e) {
      fail(e)
    }
  }

  async function toggleRead() {
    try {
      await markSeen(email.id, unread)
      notify(unread ? 'Marked as read' : 'Marked as unread')
    } catch (e) {
      fail(e)
    }
  }

  async function remove() {
    const trashId = roleId(mailboxes, 'trash')
    if (trashId && mailbox.id !== trashId) {
      const ok = await confirm({
        title: 'Move to Trash?',
        message: 'You can still find it in Trash. It is deleted permanently after 30 days.',
        confirmText: 'Move to Trash',
      })
      if (ok) await leaveWith(() => api!.move(email.id, trashId), 'Moved to Trash')
      return
    }
    const ok = await confirm({ title: 'Delete permanently?', message: 'This email will be deleted for good. This cannot be undone.', confirmText: 'Delete', danger: true })
    if (ok) await leaveWith(() => api!.destroy(email.id), 'Deleted permanently')
  }

  const inbox = mailboxes.find((m) => m.role === 'inbox')
  const junk = mailboxes.find((m) => m.role === 'junk')
  const moreItems: MenuItem[] = [
    ...(junk ? [{ label: 'Report spam', icon: <ShieldAlert size={18} />, onClick: () => leaveWith(() => api!.move(email.id, junk.id), 'Moved to Spam') }] : []),
    { header: 'Move to' },
    ...mailboxes
      .filter((m) => m.id !== mailbox.id && m.role !== 'junk')
      .map((m) => ({ label: label(m), icon: <Folder size={18} />, onClick: () => leaveWith(() => api!.move(email.id, m.id), `Moved to ${label(m)}`) })),
  ]

  // Phone: actions live in the blue top bar (like Gmail)
  const { target, setActive } = useMobileBar()
  useEffect(() => {
    setActive(true)
    return () => setActive(false)
  }, [setActive])

  const phoneBar = (
    <>
      <button
        onClick={() => navigate(back)}
        aria-label={`Back to ${backLabel ?? label(mailbox)}`}
        className="inline-flex h-11 w-11 items-center justify-center rounded-full text-white hover:bg-white/15"
      >
        <ArrowLeft size={24} />
      </button>
      <div className="ml-auto flex items-center gap-1">
        {isSpam ? (
          <>
            {inbox && <IconBtn onDark icon={Check} text="Not spam" onClick={() => leaveWith(() => api!.move(email.id, inbox.id), 'Moved to Inbox (not spam)')} />}
            <IconBtn onDark icon={Trash2} text="Delete" onClick={remove} />
          </>
        ) : (
          <>
            <IconBtn onDark icon={Trash2} text="Delete" onClick={remove} />
            <IconBtn onDark icon={unread ? MailOpen : Mail} text={unread ? 'Mark as read' : 'Mark as unread'} onClick={toggleRead} />
            <Menu onDark trigger={<MoreVertical size={20} />} title="More" items={moreItems} />
          </>
        )}
      </div>
    </>
  )

  return (
    <>
      {target && createPortal(phoneBar, target)}

      {/* Tablet/laptop: bar at the top of the email */}
      <div className="sticky top-0 z-10 -mx-6 -mt-6 mb-6 hidden items-center gap-1 border-b border-gray-100 bg-white/95 px-4 py-2 backdrop-blur md:flex">
        {isSpam ? (
          <>
            {inbox && (
              <button
                className="inline-flex h-10 items-center gap-2 rounded-full bg-brand-800 px-4 font-medium text-white hover:bg-brand-900"
                onClick={() => leaveWith(() => api!.move(email.id, inbox.id), 'Moved to Inbox (not spam)')}
              >
                <Check size={18} /> Not spam
              </button>
            )}
            <div className="ml-auto">
              <IconBtn icon={Trash2} text="Delete" onClick={remove} />
            </div>
          </>
        ) : (
          <>
            <button
              className="inline-flex h-10 items-center gap-2 rounded-full bg-brand-800 px-4 font-medium text-white hover:bg-brand-900"
              onClick={() => compose('reply')}
            >
              <Reply size={18} /> Reply
            </button>
            <IconBtn icon={ReplyAll} text="Reply all" showText onClick={() => compose('replyAll')} />
            <IconBtn icon={Forward} text="Forward" showText onClick={() => compose('forward')} />
            <div className="ml-auto flex items-center gap-1">
              <IconBtn icon={Trash2} text="Delete" onClick={remove} />
              <IconBtn icon={unread ? MailOpen : Mail} text={unread ? 'Mark as read' : 'Mark as unread'} onClick={toggleRead} />
              <Menu trigger={<MoreVertical size={20} />} title="More" items={moreItems} />
            </div>
          </>
        )}
      </div>
    </>
  )
}

// Big reply buttons at the end of the email (like Gmail)
export function ReplyBar({ email, mailbox }: { email: EmailFull; mailbox: Mailbox }) {
  const compose = useComposeLink(email, mailbox)
  const pill = 'inline-flex h-11 items-center gap-2 rounded-full border border-gray-200 px-5 font-medium text-gray-800 hover:bg-gray-50'
  return (
    <div className="mt-8 flex flex-wrap gap-2 pb-6">
      <button className={pill} onClick={() => compose('reply')}>
        <Reply size={18} /> Reply
      </button>
      <button className={pill} onClick={() => compose('replyAll')}>
        <ReplyAll size={18} /> Reply all
      </button>
      <button className={pill} onClick={() => compose('forward')}>
        <Forward size={18} /> Forward
      </button>
    </div>
  )
}
