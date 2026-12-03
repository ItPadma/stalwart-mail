import type { Address, Attachment, EmailFull } from '../types/mail'
import { bodyText, names, sizeText, when } from './format'

export type ComposeInitial = {
  mode: 'new' | 'reply' | 'replyAll' | 'forward' | 'draft'
  to?: string
  cc?: string
  subject?: string
  body?: string
  inReplyTo?: string[]
  references?: string[]
  existing?: Attachment[] // attachments kept from the original (forward)
  originalId?: string
  draftId?: string // set when continuing a saved draft
}

const addrList = (a: Address[] | null) => (a ?? []).map((x) => x.email)
const unique = (list: string[], without: string) =>
  [...new Set(list.map((e) => e.toLowerCase()))].filter((e) => e !== without.toLowerCase())
const prefixed = (prefix: string, subject: string | null) => {
  const s = subject || ''
  return s.toLowerCase().startsWith(prefix.toLowerCase()) ? s : `${prefix} ${s}`
}

export function buildReply(m: EmailFull, me: string, all: boolean): ComposeInitial {
  const sender = addrList(m.replyTo?.length ? m.replyTo : m.from)
  const to = all ? unique([...sender, ...addrList(m.to)], me) : sender
  const cc = all ? unique(addrList(m.cc), me).filter((e) => !to.includes(e)) : []
  const text = bodyText(m).trim()
  const files = (m.attachments ?? []).map((a) => `${a.name || 'attachment'} (${sizeText(a.size)})`)
  const quoted = [
    ...(text ? text.split('\n') : []),
    ...(files.length ? [`[${files.length} attachment(s), not included in this reply: ${files.join(', ')}]`] : []),
  ]
    .map((l) => `> ${l}`)
    .join('\n')
  const msgId = m.messageId?.[0]
  return {
    mode: all ? 'replyAll' : 'reply',
    to: to.join(', '),
    cc: cc.join(', '),
    subject: prefixed('Re:', m.subject),
    body: `\n\nOn ${when(m.receivedAt)}, ${names(m.from)} wrote:\n${quoted}`,
    inReplyTo: msgId ? [msgId] : undefined,
    references: msgId ? [...(m.references ?? []), msgId] : undefined,
    originalId: m.id,
  }
}

export function buildForward(m: EmailFull): ComposeInitial {
  return {
    mode: 'forward',
    subject: prefixed('Fwd:', m.subject),
    body:
      `\n\n---------- Forwarded message ----------\n` +
      `From: ${names(m.from)}\nDate: ${when(m.receivedAt)}\nSubject: ${m.subject || ''}\nTo: ${names(m.to)}\n\n` +
      bodyText(m),
    existing: m.attachments ?? [],
    originalId: m.id,
  }
}

// Continue a saved draft from the Drafts folder
export function buildFromDraft(m: EmailFull): ComposeInitial {
  return {
    mode: 'draft',
    to: addrList(m.to).join(', '),
    cc: addrList(m.cc).join(', '),
    subject: m.subject ?? '',
    body: bodyText(m),
    existing: m.attachments ?? [],
    inReplyTo: m.inReplyTo ?? undefined,
    references: m.references ?? undefined,
    draftId: m.id,
  }
}
