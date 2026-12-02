import { NavLink, useNavigate } from 'react-router'
import { useMailboxes } from '../hooks/useMail'
import { useNotice } from '../hooks/useNotice'
import { folderSlug, label } from '../utils/format'

export default function Sidebar() {
  const { data: mailboxes = [] } = useMailboxes()
  const navigate = useNavigate()
  const { clear } = useNotice()

  return (
    <nav className="w-52 shrink-0 overflow-y-auto border-r bg-gray-50 p-2">
      <button
        className="mb-2 w-full rounded bg-blue-600 px-3 py-2 text-white hover:bg-blue-700"
        onClick={() => {
          clear()
          navigate('/compose')
        }}
      >
        ✏️ New email
      </button>
      {mailboxes.map((m) => (
        <NavLink
          key={m.id}
          to={`/mail/${folderSlug(m)}`}
          className={({ isActive }) => `flex justify-between rounded px-3 py-2 hover:bg-gray-200 ${isActive ? 'bg-gray-200 font-semibold' : ''}`}
        >
          <span>{label(m)}</span>
          {m.unreadEmails > 0 && <span className="text-blue-600">{m.unreadEmails}</span>}
        </NavLink>
      ))}
    </nav>
  )
}
