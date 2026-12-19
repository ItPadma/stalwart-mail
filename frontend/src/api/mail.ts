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

    async setSeenMany(ids: string[], seen: boolean) {
      for (let i = 0; i < ids.length; i += 100) {
        const update = Object.fromEntries(ids.slice(i, i + 100).map((id) => [id, { 'keywords/$seen': seen ? true : null }]))
        await call([['Email/set', { accountId, update }, 's']])
      }
    },

    async move(id: string, mailboxId: string) {
      await call([['Email/set', { accountId, update: { [id]: { mailboxIds: { [mailboxId]: true } } } }, 'm']])
    },

    async moveMany(ids: string[], mailboxId: string) {
      for (let i = 0; i < ids.length; i += 100) {
        const update = Object.fromEntries(ids.slice(i, i + 100).map((id) => [id, { mailboxIds: { [mailboxId]: true } }]))
        await call([['Email/set', { accountId, update }, 'm']])
      }
    },

    async destroy(id: string) {
      await call([['Email/set', { accountId, destroy: [id] }, 'd']])
    },

    async destroyMany(ids: string[]) {
      for (let i = 0; i < ids.length; i += 100) {
        await call([['Email/set', { accountId, destroy: ids.slice(i, i + 100) }, 'd']])
      }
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
    // Returns waitingForApproval = true when the server's virus/attachment check held it in quarantine.
    // Returns refused = recipients the server refused right away (e.g. an address of ours that doesn't exist):
    // Stalwart sends no bounce for those, it only reports them in the submission's deliveryStatus.
    // When every recipient is refused the email goes back to Drafts (draftId) instead of staying in Sent.
    async send(
      input: SendInput,
      onStatus: (text: string) => void,
      oldDraftId?: string,
    ): Promise<{ waitingForApproval: boolean; refused: { email: string; reason: string }[]; allRefused: boolean; draftId?: string }> {
      const uploaded = await uploadFiles(input.files, onStatus)

      onStatus('Sending…')
      const identityId = await getIdentityId(getToken(), session, input.fromEmail, input.fromName, accountId)
      // Step 1: create the email (in Drafts)
      const [[, created]] = await call([['Email/set', { accountId, create: { draft: draftEmail(input, [...input.existing, ...uploaded]) } }, 'c']])
      const emailId = created.created?.draft?.id as string | undefined
      if (!emailId) throw new Error('Could not prepare the email')

      // Step 2: send it
      const calls: MethodCall[] = [
        [
          'EmailSubmission/set',
          {
            accountId,
            create: { send: { emailId, identityId } },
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
      // What happened to each recipient (filled in straight away for recipients refused while sending)
      calls.push(['EmailSubmission/get', { accountId, '#ids': { resultOf: 's', name: 'EmailSubmission/set', path: '/created/*/id' } }, 'ds'])
      let responses: Awaited<ReturnType<typeof call>>
      try {
        responses = await call(calls)
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        // The server's check kept it in quarantine: it answers "250 … queued" but the email is not sent yet.
        // Clean up the prepared copy and the old draft: the quarantine holds the email now.
        const held = /forbiddenToSend/i.test(msg) && /\b250\b/.test(msg)
        await call([['Email/set', { accountId, destroy: [emailId, ...(held && oldDraftId ? [oldDraftId] : [])] }, 'd']]).catch(() => {})
        if (held) return { waitingForApproval: true, refused: [], allRefused: false }
        throw e
      }
      const status = (responses.find((r) => r[2] === 'ds')?.[1]?.list?.[0]?.deliveryStatus ?? {}) as Record<string, { delivered?: string; smtpReply?: string }>
      const refused = Object.entries(status)
        .filter(([, s]) => s.delivered === 'no')
        .map(([email, s]) => ({ email, reason: /does not exist|unknown|no such/i.test(s.smtpReply ?? '') ? 'address does not exist' : (s.smtpReply ?? 'refused').replace(/^\d{3}\s+[\d.]+\s*/, '') }))
      const recipients = new Set([...input.to, ...input.cc].map((a) => a.toLowerCase()))
      const allRefused = refused.length > 0 && [...recipients].every((r) => refused.some((x) => x.email.toLowerCase() === r))
      if (allRefused) {
        // nobody got it: put it back in Drafts so it can be corrected and sent again
        await call([['Email/set', { accountId, update: { [emailId]: { mailboxIds: { [input.draftsId]: true }, 'keywords/$draft': true } } }, 'b']]).catch(() => {})
        return { waitingForApproval: false, refused, allRefused: true, draftId: emailId }
      }
      return { waitingForApproval: false, refused, allRefused: false }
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
