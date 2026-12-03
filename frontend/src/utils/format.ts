import type { Address, Attachment, EmailFull, Mailbox } from '../types/mail'

export const MB = 1024 * 1024
export const mb = (bytes: number) => (bytes / MB).toFixed(1)
export const sizeText = (bytes: number) => (bytes > MB ? `${mb(bytes)} MB` : `${Math.ceil(bytes / 1024)} KB`)
export const when = (iso: string) => new Date(iso).toLocaleString()
export const timeOnly = (d: Date) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
// Short date for lists: time if today, "2 Dec" this year, "2 Dec 2025" older
export function shortDate(iso: string) {
  const d = new Date(iso)
  const now = new Date()
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString([], { day: 'numeric', month: 'short' })
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })
}
// Group name for the list: Today, Yesterday, Last 7 days, Earlier this month, then "November 2026"
export function dateGroup(iso: string) {
  const d = new Date(iso)
  const now = new Date()
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const days = Math.round((day(now) - day(d)) / 86400000)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 7) return 'Last 7 days'
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()) return 'Earlier this month'
  return d.toLocaleDateString([], { month: 'long', year: 'numeric' })
}
export const firstName = (a: Address[] | null) => (a?.[0] ? a[0].name || a[0].email : '(unknown)')
export const names = (a: Address[] | null) => a?.map((x) => x.name || x.email).join(', ') || '(unknown)'

// ---- Folders ----
const ROLE_ORDER = ['inbox', 'drafts', 'sent', 'archive', 'junk', 'trash']
const ROLE_SLUG: Record<string, string> = { inbox: 'inbox', drafts: 'drafts', sent: 'sent', archive: 'archive', junk: 'spam', trash: 'trash' }

export function sortMailboxes(list: Mailbox[]) {
  const rank = (m: Mailbox) => {
    const i = m.role ? ROLE_ORDER.indexOf(m.role) : -1
    return i === -1 ? 100 + m.sortOrder : i
  }
  return [...list].sort((a, b) => rank(a) - rank(b))
}

// Name shown in the app (the folder keeps its standard role on the server)
const ROLE_LABEL: Record<string, string> = { junk: 'Spam', sent: 'Sent', trash: 'Trash' }
export const label = (m: Mailbox) => (m.role && ROLE_LABEL[m.role]) || m.name
// Part of the URL: /mail/inbox, /mail/spam, or the folder id for custom folders
export const folderSlug = (m: Mailbox) => (m.role && ROLE_SLUG[m.role]) || m.id
export const findFolder = (list: Mailbox[], slug?: string) => list.find((m) => folderSlug(m) === slug)
export const roleId = (list: Mailbox[], role: string) => list.find((m) => m.role === role)?.id

// ---- Email content ----
export const isInlineImage = (a: Attachment) => !!a.cid && a.disposition !== 'attachment' && a.type.startsWith('image/')

export const htmlOf = (m: EmailFull) =>
  (m.htmlBody ?? [])
    .filter((p) => p.type === 'text/html')
    .map((p) => m.bodyValues[p.partId]?.value ?? '')
    .join('')

// Plain text of the email. HTML is converted to text without being displayed (no scripts, no images).
export function bodyText(m: EmailFull): string {
  return (m.textBody ?? [])
    .map((p) => {
      const v = m.bodyValues[p.partId]?.value ?? ''
      return p.type === 'text/html' ? new DOMParser().parseFromString(v, 'text/html').body.textContent ?? '' : v
    })
    .join('\n')
}

// ---- Addresses ----
export const splitAddresses = (text: string) => text.split(/[,;]/).map((s) => s.trim()).filter(Boolean)
export const isValidAddress = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)
