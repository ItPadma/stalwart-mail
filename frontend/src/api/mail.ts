// Mail actions used by the screens. Each function is one clear job.
import { LIMITS } from '../config'
import type { Attachment, EmailFull, EmailSummary, Mailbox } from '../types/mail'
import { sortMailboxes } from '../utils/format'
import { downloadBlob, getIdentityId, jmap, mailAccountId, uploadBlob, type MethodCall, type Session } from './jmap'

export type SendInput = {
  fromEmail: string
  fromName: string
  to: string[]
  cc: string[]
  subject: string
  body: string
  files: File[] // new files to upload
  existing: Pick<Attachment, 'blobId' | 'name' | 'type'>[] // files already on the server (forward)
  inReplyTo?: string[]
  references?: string[]
  originalId?: string // email we reply to / forward
  originalKeyword?: '$answered' | '$forwarded'
  draftsId: string
  sentId: string
}

export type DraftInput = Omit<SendInput, 'sentId' | 'originalId' | 'originalKeyword'>

const SUMMARY_PROPS = ['from', 'to', 'subject', 'receivedAt', 'preview', 'keywords', 'hasAttachment', 'mailboxIds']
const FULL_PROPS = [...SUMMARY_PROPS, 'to', 'cc', 'replyTo', 'messageId', 'references', 'inReplyTo', 'textBody', 'htmlBody', 'bodyValues', 'attachments']

// accountId: the person's own mailbox (default) or a shared mailbox they belong to
export function createMailApi(getToken: () => string, session: Session, accountId = mailAccountId(session)) {
  const call = (calls: MethodCall[]) => jmap(getToken(), session, calls)

  // Upload new files; returns them as attachments for the email, and as Attachment objects for the form
  async function uploadFiles(files: File[], onStatus: (text: string) => void): Promise<Attachment[]> {
    const out: Attachment[] = []
    for (let i = 0; i < files.length; i++) {
      const f = files[i]
      onStatus(`Uploading ${i + 1}/${files.length}: ${f.name}…`)
      const blob = await uploadBlob(getToken(), session, f, accountId)
      out.push({ blobId: blob.blobId, name: f.name, size: f.size, type: f.type || 'application/octet-stream', cid: null, disposition: 'attachment' })
    }
    return out
  }

  return {
    session,
    accountId,

    // My storage use (JMAP Quotas, RFC 9425). null = the server gives no size limit to show.
    async getStorage(): Promise<{ used: number; limit: number } | null> {
      const QUOTA = 'urn:ietf:params:jmap:quota'
      if (!session.capabilities[QUOTA]) return null
      const quotaAccount = session.primaryAccounts[QUOTA] ?? accountId
      const [[, res]] = await jmap(getToken(), session, [['Quota/get', { accountId: quotaAccount, ids: null }, 'q']], [QUOTA])
      const list = res.list as { resourceType: string; scope: string; used: number; hardLimit: number }[]
      const q = list.find((x) => x.resourceType === 'octets' && x.scope === 'account') ?? list.find((x) => x.resourceType === 'octets')
      return q ? { used: q.used, limit: q.hardLimit } : null
    },

    async getMailboxes(): Promise<Mailbox[]> {
      const [[, res]] = await call([
        ['Mailbox/get', { accountId, ids: null, properties: ['name', 'role', 'unreadEmails', 'totalEmails', 'sortOrder'] }, 'm'],
      ])
      return sortMailboxes(res.list)
    },

    // One page of a folder (newest first). position = how many to skip.
    async getEmails(mailboxId: string, position = 0): Promise<{ list: EmailSummary[]; total: number; position: number }> {
      const res = await call([
        [
          'Email/query',
          { accountId, filter: { inMailbox: mailboxId }, sort: [{ property: 'receivedAt', isAscending: false }], position, limit: LIMITS.listSize, calculateTotal: true },
          'q',
        ],
        ['Email/get', { accountId, '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' }, properties: SUMMARY_PROPS }, 'g'],
      ])
      return { list: res[1][1].list, total: res[0][1].total ?? 0, position }
    },

    // Search all folders (filter built by utils/search.ts), newest first
    async search(filter: Record<string, unknown>): Promise<EmailSummary[]> {
      const res = await call([
        ['Email/query', { accountId, filter, sort: [{ property: 'receivedAt', isAscending: false }], limit: LIMITS.listSize }, 'q'],
        ['Email/get', { accountId, '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' }, properties: SUMMARY_PROPS }, 'g'],
      ])
      return res[1][1].list
    },

    async getEmail(id: string): Promise<EmailFull | null> {
      const [[, res]] = await call([
        ['Email/get', { accountId, ids: [id], properties: FULL_PROPS, fetchTextBodyValues: true, fetchHTMLBodyValues: true, maxBodyValueBytes: LIMITS.maxBodyBytes }, 'g'],
      ])
      return res.list[0] ?? null
    },

    async setSeen(id: string, seen: boolean) {
      await call([['Email/set', { accountId, update: { [id]: { 'keywords/$seen': seen ? true : null } } }, 's']])
    },

    async move(id: string, mailboxId: string) {
      await call([['Email/set', { accountId, update: { [id]: { mailboxIds: { [mailboxId]: true } } } }, 'm']])
    },

    async destroy(id: string) {
      await call([['Email/set', { accountId, destroy: [id] }, 'd']])
    },

    // Permanently delete every email in one folder (used for "Empty now" in Trash / Spam)
    async emptyFolder(mailboxId: string): Promise<number> {
      let deleted = 0
      for (;;) {
        const [[, q]] = await call([['Email/query', { accountId, filter: { inMailbox: mailboxId }, limit: 200 }, 'q']])
        const ids: string[] = q.ids ?? []
        if (ids.length === 0) return deleted
        await call([['Email/set', { accountId, destroy: ids }, 'd']])
        deleted += ids.length
      }
    },

    download(a: Attachment) {
      return downloadBlob(getToken(), session, a.blobId, a.name || 'attachment', a.type, accountId)
    },

    // Save (or re-save) a draft. JMAP emails can't be edited, so a new draft replaces the old one.
    async saveDraft(input: DraftInput, oldDraftId?: string): Promise<{ id: string; uploaded: Attachment[] }> {
      const uploaded = await uploadFiles(input.files, () => {})
      const create = draftEmail(input, [...input.existing, ...uploaded])
      const [[, res]] = await call([['Email/set', { accountId, create: { draft: create }, ...(oldDraftId ? { destroy: [oldDraftId] } : {}) }, 'c']])
      const id = res.created?.draft?.id
      if (!id) throw new Error('Could not save the draft')
      return { id, uploaded }
    },

    // Send. If the email was a saved draft, that draft is removed after sending.
    async send(input: SendInput, onStatus: (text: string) => void, oldDraftId?: string) {
      const uploaded = await uploadFiles(input.files, onStatus)

      onStatus('Sending…')
      const identityId = await getIdentityId(getToken(), session, input.fromEmail, input.fromName, accountId)
      const calls: MethodCall[] = [
        ['Email/set', { accountId, create: { draft: draftEmail(input, [...input.existing, ...uploaded]) } }, 'c'],
        [
          'EmailSubmission/set',
          {
            accountId,
            create: { send: { emailId: '#draft', identityId } },
            onSuccessUpdateEmail: {
              '#send': { [`mailboxIds/${input.draftsId}`]: null, [`mailboxIds/${input.sentId}`]: true, 'keywords/$draft': null },
            },
          },
          's',
        ],
      ]
      if (oldDraftId) calls.push(['Email/set', { accountId, destroy: [oldDraftId] }, 'x'])
      if (input.originalId && input.originalKeyword) {
        calls.push(['Email/set', { accountId, update: { [input.originalId]: { [`keywords/${input.originalKeyword}`]: true } } }, 'o'])
      }
      await call(calls)
    },
  }
}

export type MailApi = ReturnType<typeof createMailApi>

// The email object for Email/set (used for drafts and for sending)
function draftEmail(input: DraftInput, files: Pick<Attachment, 'blobId' | 'name' | 'type'>[]) {
  return {
    mailboxIds: { [input.draftsId]: true },
    keywords: { $draft: true, $seen: true },
    from: [{ name: input.fromName, email: input.fromEmail }],
    ...(input.to.length ? { to: input.to.map((email) => ({ email })) } : {}),
    ...(input.cc.length ? { cc: input.cc.map((email) => ({ email })) } : {}),
    subject: input.subject,
    ...(input.inReplyTo?.length ? { inReplyTo: input.inReplyTo } : {}),
    ...(input.references?.length ? { references: input.references } : {}),
    bodyValues: { body: { value: input.body } },
    textBody: [{ partId: 'body', type: 'text/plain' }],
    attachments: files.map((f) => ({ blobId: f.blobId, type: f.type || 'application/octet-stream', name: f.name || 'attachment', disposition: 'attachment' })),
  }
}
