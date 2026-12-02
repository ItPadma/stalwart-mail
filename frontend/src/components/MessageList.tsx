import { useEmails } from '../hooks/useMail'
import type { Mailbox } from '../types/mail'
import { folderSlug } from '../utils/format'
import EmailList from './EmailList'

// Emails of one folder
export default function MessageList({ mailbox, selectedId, className = '' }: { mailbox: Mailbox; selectedId?: string; className?: string }) {
  const { data: emails = [], isLoading } = useEmails(mailbox.id)
  const slug = folderSlug(mailbox)
  return (
    <section className={`overflow-y-auto border-r ${className}`}>
      <EmailList emails={emails} isLoading={isLoading} selectedId={selectedId} hrefFor={(id) => `/mail/${slug}/${id}`} empty="No emails in this folder." />
    </section>
  )
}
