import { Archive, FileText, Folder, Inbox, Pencil, Send, ShieldAlert, Trash2, Users, type LucideIcon } from 'lucide-react'
import { NavLink, useNavigate } from 'react-router'
import { useMailboxes } from '../hooks/useMail'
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
    <nav className="h-full w-64 shrink-0 overflow-y-auto bg-gray-50 p-3 lg:w-56">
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
    </nav>
  )
}
