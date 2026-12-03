import { MailOpen, Pencil } from 'lucide-react'
import { Link, Navigate, useParams } from 'react-router'
import AppLayout from '../components/AppLayout'
import MessageList from '../components/MessageList'
import MessageView from '../components/MessageView'
import { AccountProvider, basePath, useAccountId } from '../hooks/useAccount'
import { useMailboxes } from '../hooks/useMail'
import { findFolder } from '../utils/format'

// /mail/:folder                     -> own folder list
// /mail/:folder/:emailId            -> own folder list + open email
// /shared/:account/:folder[/:email] -> the same for a shared mailbox (e.g. sales@)
// Phone: shows the list OR the email. Tablet and up: list and email side by side.
export default function MailPage() {
  const { account } = useParams()
  return (
    <AccountProvider key={account ?? 'me'} accountId={account ?? null}>
      <MailView />
    </AccountProvider>
  )
}

function MailView() {
  const { folder, emailId } = useParams()
  const accountId = useAccountId()
  const base = basePath(accountId)
  const { data: mailboxes, isLoading, error } = useMailboxes()
  const mailbox = mailboxes ? findFolder(mailboxes, folder) : undefined

  // A shared mailbox you are no longer a member of: back to your own inbox
  if (accountId && error) return <Navigate to="/mail/inbox" replace />
  if (!isLoading && mailboxes && !mailbox) return <Navigate to={`${base}/inbox`} replace />

  return (
    <AppLayout>
      {mailbox && (
        <MessageList
          mailbox={mailbox}
          selectedId={emailId}
          className={`w-full shrink-0 md:w-80 xl:w-96 ${emailId ? 'hidden md:flex' : 'flex'}`}
        />
      )}
      <article className={`min-w-0 flex-1 overflow-y-auto p-4 md:p-6 ${emailId ? 'block' : 'hidden md:block'}`}>
        {mailbox && emailId ? (
          <MessageView key={emailId} id={emailId} mailbox={mailbox} />
        ) : (
          <div className="flex h-full animate-fade-in flex-col items-center justify-center gap-3 text-center text-gray-400">
            <MailOpen size={56} strokeWidth={1.25} />
            <p className="text-base">Select an email to read it.</p>
          </div>
        )}
      </article>

      {/* Phone: floating "new email" button (hidden while reading an email) */}
      {!emailId && (
        <Link
          to={accountId ? `/compose?account=${accountId}&back=inbox` : '/compose'}
          aria-label="New email"
          className="fixed bottom-5 right-5 z-30 flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-800 text-white shadow-lg hover:bg-brand-900 md:hidden"
        >
          <Pencil size={22} />
        </Link>
      )}
    </AppLayout>
  )
}
