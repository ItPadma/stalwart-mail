import { Navigate, useParams } from 'react-router'
import AppLayout from '../components/AppLayout'
import MessageList from '../components/MessageList'
import MessageView from '../components/MessageView'
import { useMailboxes } from '../hooks/useMail'
import { findFolder } from '../utils/format'

// /mail/:folder            -> folder list
// /mail/:folder/:emailId   -> folder list + open email
export default function MailPage() {
  const { folder, emailId } = useParams()
  const { data: mailboxes, isLoading } = useMailboxes()
  const mailbox = mailboxes ? findFolder(mailboxes, folder) : undefined

  if (!isLoading && mailboxes && !mailbox) return <Navigate to="/mail/inbox" replace />

  return (
    <AppLayout>
      {mailbox && <MessageList mailbox={mailbox} selectedId={emailId} />}
      <article className="min-w-0 flex-1 overflow-y-auto p-6">
        {mailbox && emailId ? (
          <MessageView key={emailId} id={emailId} mailbox={mailbox} />
        ) : (
          <p className="text-gray-500">Select an email to read it.</p>
        )}
      </article>
    </AppLayout>
  )
}
