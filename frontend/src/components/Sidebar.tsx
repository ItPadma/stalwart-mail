import { Activity, Archive, CalendarDays, CalendarHeart, Cloud, DatabaseBackup, FileClock, FileText, Folder, Inbox, Pencil, ScrollText, Send, ShieldAlert, Trash2, User, Users, UsersRound, Video, type LucideIcon } from 'lucide-react'
import { NavLink, useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { useAuth } from 'react-oidc-context'
import { adminApi } from '../api/admin'
import { sharedLabel } from '../hooks/useAccount'
import { useMailboxes, useStorage } from '../hooks/useMail'
import { useMailApi } from '../hooks/useMailApi'
import type { Mailbox } from '../types/mail'
import { useNotice } from '../hooks/useNotice'
import { useIsAdmin, useRoles } from '../hooks/useRoles'
import { folderSlug, label } from '../utils/format'

const ICONS: Record<string, LucideIcon> = { inbox: Inbox, drafts: FileText, sent: Send, archive: Archive, junk: ShieldAlert, trash: Trash2 }

export default function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { data: mailboxes = [] } = useMailboxes(null) // always your own folders here
  const { sharedAccounts } = useMailApi(null)
  const navigate = useNavigate()
  const { clear } = useNotice()
  const isAdmin = useIsAdmin()
  const roles = useRoles()
  const canSeeBackups = roles.includes('mail-super-admin') || roles.includes('mail-admin')
  const canSeeTerms = roles.includes('mail-super-admin')
  const canSeeAudit = roles.includes('mail-super-admin') || roles.includes('mail-auditor')
  const canSeeMonitoring = ['mail-super-admin', 'mail-admin', 'mail-monitoring'].some((r) => roles.includes(r))

  return (
    <nav className="flex h-full w-64 shrink-0 flex-col overflow-y-auto bg-gray-50 p-3 lg:w-56">
      {sharedAccounts.length > 0 && <SectionTitle icon={User} text="Personal" />}
      <button
        className={`${sharedAccounts.length > 0 ? 'mt-2' : ''} mb-3 flex w-full items-center justify-center gap-2 rounded-2xl bg-brand-800 px-3 py-2.5 font-medium text-white shadow-sm hover:bg-brand-900`}
        onClick={() => {
          clear()
          onNavigate?.()
          navigate('/compose')
        }}
      >
        <Pencil size={16} /> New email
      </button>
      <NavLink to="/calendar" onClick={onNavigate} className={linkClass}>
        <CalendarDays size={18} className="shrink-0" />
        <span className="flex-1 truncate">Calendar</span>
      </NavLink>
      <NavLink to="/meet" onClick={onNavigate} className={linkClass}>
        <Video size={18} className="shrink-0" />
        <span className="flex-1 truncate">Meet</span>
      </NavLink>
      <div className="my-2 border-t border-gray-200" />
      {mailboxes.filter(shown).map((m) => (
        <FolderLink key={m.id} mailbox={m} to={`/mail/${folderSlug(m)}`} onNavigate={onNavigate} />
      ))}

      {/* Shared mailboxes you are a member of (e.g. Sales) */}
      {sharedAccounts.map((a) => (
        <SharedSection key={a.id} account={a} onNavigate={onNavigate} />
      ))}

      {(isAdmin || canSeeAudit || canSeeMonitoring) && (
        <>
          <div className="mb-1 mt-5 px-3 text-xs font-medium uppercase tracking-wide text-gray-400">Admin</div>
          {isAdmin && (<>
          <NavLink to="/admin/staff" onClick={onNavigate} className={wrapLinkClass}>
            <Users size={18} className="mt-0.5 shrink-0" />
            <span className="flex-1 leading-snug">Staff</span>
          </NavLink>
          <NavLink to="/admin/shared" onClick={onNavigate} className={wrapLinkClass}>
            <UsersRound size={18} className="mt-0.5 shrink-0" />
            <span className="flex-1 leading-snug">Shared &amp; group accounts</span>
          </NavLink>
          <NavLink to="/admin/quarantine" onClick={onNavigate} className={wrapLinkClass}>
            <ShieldAlert size={18} className="mt-0.5 shrink-0" />
            <span className="flex-1 leading-snug">Quarantine</span>
            <QuarantineBadge />
          </NavLink>
          <NavLink to="/admin/holidays" onClick={onNavigate} className={wrapLinkClass}>
            <CalendarHeart size={18} className="mt-0.5 shrink-0" />
            <span className="flex-1 leading-snug">Holidays</span>
          </NavLink>
          {canSeeBackups && (
            <NavLink to="/admin/backups" onClick={onNavigate} className={wrapLinkClass}>
              <DatabaseBackup size={18} className="mt-0.5 shrink-0" />
              <span className="flex-1 leading-snug">Backups</span>
            </NavLink>
          )}
          {canSeeBackups && (
            <NavLink to="/admin/archive" onClick={onNavigate} className={wrapLinkClass}>
              <Archive size={18} className="mt-0.5 shrink-0" />
              <span className="flex-1 leading-snug">Archive</span>
            </NavLink>
          )}
          </>)}
          {canSeeMonitoring && (
            <NavLink to="/admin/monitoring" onClick={onNavigate} className={wrapLinkClass}>
              <Activity size={18} className="mt-0.5 shrink-0" />
              <span className="flex-1 leading-snug">Monitoring</span>
            </NavLink>
          )}
          {canSeeAudit && (
            <NavLink to="/admin/audit" onClick={onNavigate} className={wrapLinkClass}>
              <FileClock size={18} className="mt-0.5 shrink-0" />
              <span className="flex-1 leading-snug">Audit log</span>
            </NavLink>
          )}
          {canSeeTerms && (
            <NavLink to="/admin/meet" onClick={onNavigate} className={wrapLinkClass}>
              <Video size={18} className="mt-0.5 shrink-0" />
              <span className="flex-1 leading-snug">Meet settings</span>
            </NavLink>
          )}
          {canSeeTerms && (
            <NavLink to="/admin/terms" onClick={onNavigate} className={wrapLinkClass}>
              <ScrollText size={18} className="mt-0.5 shrink-0" />
              <span className="flex-1 leading-snug">Terms &amp; Conditions</span>
            </NavLink>
          )}
        </>
      )}

      <StorageMeter />
    </nav>
  )
}

const linkClass = ({ isActive }: { isActive: boolean }) =>
  `mb-0.5 flex items-center gap-3 rounded-full px-3 py-2 transition-colors duration-150 ${isActive ? 'bg-brand-100 font-semibold text-brand-900' : 'text-gray-700 hover:bg-gray-100'}`

// Number of held emails, refreshed every minute
function QuarantineBadge() {
  const auth = useAuth()
  const { data } = useQuery({
    queryKey: ['admin', 'quarantine', 'count'],
    queryFn: () => adminApi.quarantineCount(auth.user?.access_token ?? ''),
    refetchInterval: 60_000,
  })
  if (!data?.count) return null
  return <span className="rounded-full bg-amber-500 px-2 text-xs font-semibold text-white">{data.count}</span>
}

// Admin links may wrap to 2 lines: the icon stays level with the first line
const wrapLinkClass = ({ isActive }: { isActive: boolean }) =>
  `mb-0.5 flex items-start gap-3 rounded-2xl px-3 py-2 transition-colors duration-150 ${isActive ? 'bg-brand-100 font-semibold text-brand-900' : 'text-gray-700 hover:bg-gray-100'}`

function FolderLink({ mailbox: m, to, onNavigate }: { mailbox: Mailbox; to: string; onNavigate?: () => void }) {
  const Icon = (m.role && ICONS[m.role]) || Folder
  return (
    <NavLink to={to} onClick={onNavigate} className={linkClass}>
      <Icon size={18} className="shrink-0" />
      <span className="flex-1 truncate">{label(m)}</span>
      {m.unreadEmails > 0 && <span className="rounded-full bg-brand-800 px-2 text-xs font-semibold text-white">{m.unreadEmails}</span>}
    </NavLink>
  )
}

// "Calendar updates": where Stalwart's own calendar emails wait until admin-api deletes them (not for people)
const shown = (m: Mailbox) => m.name !== 'Calendar updates'

// One shared mailbox: its name, a "write as" button and its folders
function SharedSection({ account, onNavigate }: { account: { id: string; name: string }; onNavigate?: () => void }) {
  const { data: boxes = [], isError } = useMailboxes(account.id)
  const navigate = useNavigate()
  const title = sharedLabel(account.name)
  if (isError) return null
  return (
    <div className="mt-5">
      <SectionTitle icon={UsersRound} text={title} hint={account.name} />
      <button
        className="mb-3 mt-2 flex w-full items-center justify-center gap-2 rounded-2xl bg-white px-3 py-2 font-medium text-brand-800 shadow-sm ring-1 ring-brand-200 hover:bg-brand-50"
        title={`New email as ${account.name}`}
        onClick={() => {
          onNavigate?.()
          navigate(`/compose?account=${account.id}&back=inbox`)
        }}
      >
        <Pencil size={16} /> New email
      </button>
      {boxes.filter(shown).map((m) => (
        <FolderLink key={m.id} mailbox={m} to={`/shared/${account.id}/${folderSlug(m)}`} onNavigate={onNavigate} />
      ))}
    </div>
  )
}

function SectionTitle({ icon: Icon, text, hint }: { icon: LucideIcon; text: string; hint?: string }) {
  return (
    <div className="mb-1 flex items-center gap-2 px-3 text-xs font-medium uppercase tracking-wide text-gray-400" title={hint}>
      <Icon size={14} />
      <span className="truncate">{text}</span>
    </div>
  )
}

const GB = 1024 * 1024 * 1024
const size = (bytes: number) => (bytes >= GB ? `${(bytes / GB).toFixed(bytes >= 10 * GB ? 0 : 1)} GB` : `${Math.round(bytes / (1024 * 1024))} MB`)

// "0.4 GB of 2 GB used", like Gmail. Turns amber at 80% and red at 90% (same as Admin › Staff).
function StorageMeter() {
  const { data } = useStorage()
  if (!data) return null
  const pct = data.limit > 0 ? Math.min(100, Math.round((data.used / data.limit) * 100)) : 0
  const color = pct >= 90 ? 'bg-red-500' : pct >= 80 ? 'bg-amber-500' : 'bg-brand-600'
  return (
    <div className="mt-auto animate-fade-in px-3 pb-1 pt-6 text-xs text-gray-500" title={`${pct}% used`}>
      <div className="mb-1.5 flex items-center gap-2">
        <Cloud size={14} className="shrink-0" />
        <span>{data.limit > 0 ? `${size(data.used)} of ${size(data.limit)} used` : `${size(data.used)} used`}</span>
      </div>
      {data.limit > 0 && (
        <div className="h-1.5 overflow-hidden rounded-full bg-gray-200">
          <div className={`h-full rounded-full transition-[width] duration-500 ${color}`} style={{ width: `${pct}%` }} />
        </div>
      )}
      {pct >= 90 && <p className="mt-1.5 text-red-600">Almost full. Delete old emails or empty Trash.</p>}
    </div>
  )
}
