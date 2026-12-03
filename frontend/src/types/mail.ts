export type Mailbox = {
  id: string
  name: string
  role: string | null
  unreadEmails: number
  totalEmails: number
  sortOrder: number
}

export type Address = { name: string | null; email: string }

export type EmailSummary = {
  id: string
  from: Address[] | null
  subject: string | null
  receivedAt: string
  preview: string
  keywords: Record<string, boolean>
  hasAttachment: boolean
  mailboxIds: Record<string, boolean>
  to?: Address[] | null
}

export type BodyPart = { partId: string; type: string }

export type Attachment = {
  blobId: string
  name: string | null
  size: number
  type: string
  cid: string | null
  disposition: string | null
}

export type EmailFull = EmailSummary & {
  to: Address[] | null
  cc: Address[] | null
  replyTo: Address[] | null
  messageId: string[] | null
  references: string[] | null
  inReplyTo: string[] | null
  textBody: BodyPart[]
  htmlBody: BodyPart[]
  bodyValues: Record<string, { value: string }>
  attachments: Attachment[]
}
