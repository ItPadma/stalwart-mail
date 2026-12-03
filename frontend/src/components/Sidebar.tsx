import { Archive, Cloud, FileText, Folder, Inbox, Pencil, Send, ShieldAlert, Trash2, Users, type LucideIcon } from 'lucide-react'
import { NavLink, useNavigate } from 'react-router'
import { useMailboxes, useStorage } from '../hooks/useMail'
import { useNotice } from '../hooks/useNotice'
import { useIsAdmin } from '../hooks/useRoles'
import { folderSlug, label } from '../utils/format'

const ICONS: Record<string, LucideIcon> = { inbox: Inbox, drafts: FileText, sent: Send, archive: Archive, junk: ShieldAlert, trash: Trash2 }

export default function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { data: mailboxes = [] } = useMailboxes()
  const navigate = useNavigate()
  const { clear } = useNotice()
  const isAdmin = useIsAdmin()

  return (
    <nav className="flex h-full w-64 shrink-0 flex-col overflow-y-auto bg-gray-50 p-3 lg:w-56">
      <button
        className="mb-3 flex w-full items-center justify-center gap-2 rounded-2xl bg-brand-800 px-3 py-2.5 font-medium text-white shadow-sm hover:bg-brand-900"
        onClick={() => {
          clear()
          onNavigate?.()
          navigate('/compose')
        }}
      >
        <Pencil size={16} /> New email
      </button>
      {mailboxes.map((m) => {
        const Icon = (m.role && ICONS[m.role]) || Folder
        return (
          <NavLink
            key={m.id}
            to={`/mail/${folderSlug(m)}`}
            onClick={onNavigate}
            className={({ isActive }) =>
              `mb-0.5 flex items-center gap-3 rounded-full px-3 py-2 transition-colors duration-150 ${isActive ? 'bg-brand-100 font-semibold text-brand-900' : 'text-gray-700 hover:bg-gray-100'}`
            }
          >
            <Icon size={18} className="shrink-0" />
            <span className="flex-1 truncate">{label(m)}</span>
            {m.unreadEmails > 0 && <span className="rounded-full bg-brand-800 px-2 text-xs font-semibold text-white">{m.unreadEmails}</span>}
          </NavLink>
        )
      })}

      {isAdmin && (
        <>
          <div className="mb-1 mt-5 px-3 text-xs font-medium uppercase tracking-wide text-gray-400">Admin</div>
          <NavLink
            to="/admin/staff"
            onClick={onNavigate}
            className={({ isActive }) =>
              `mb-0.5 flex items-center gap-3 rounded-full px-3 py-2 transition-colors duration-150 ${isActive ? 'bg-brand-100 font-semibold text-brand-900' : 'text-gray-700 hover:bg-gray-100'}`
            }
          >
            <Users size={18} className="shrink-0" />
            <span className="flex-1 truncate">Staff</span>
          </NavLink>
        </>
      )}

      <StorageMeter />
    </nav>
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
