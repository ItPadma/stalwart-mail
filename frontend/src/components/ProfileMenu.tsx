import { LogOut, ShieldCheck } from 'lucide-react'
import { useNavigate } from 'react-router'
import { useEffect, useRef, useState } from 'react'
import { useMailApi } from '../hooks/useMailApi'
import { usePresence } from '../hooks/usePresence'
import Avatar from './Avatar'

// Avatar button -> small menu with name, email, account settings and log out
export default function ProfileMenu() {
  const { me, logout } = useMailApi()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const { mounted, visible } = usePresence(open, 150)

  // Close when clicking outside or pressing Escape
  useEffect(() => {
    if (!open) return
    const onClick = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', onClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div ref={ref} className="relative">
      <button className="rounded-full ring-white/40 hover:ring-2" aria-label="Account menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Avatar name={me.name || me.email} size="sm" />
      </button>

      {mounted && (
        <div
          className={`absolute right-0 z-50 mt-2 w-72 origin-top-right overflow-hidden rounded-2xl bg-white text-gray-900 shadow-xl ring-1 ring-black/5 transition duration-150 ease-out ${
            visible ? 'scale-100 opacity-100' : 'pointer-events-none scale-95 opacity-0'
          }`}
        >
          <div className="flex items-center gap-3 border-b border-gray-200 bg-gray-50 px-4 py-3">
            <Avatar name={me.name || me.email} />
            <div className="min-w-0">
              <div className="truncate font-semibold">{me.name}</div>
              <div className="truncate text-gray-500">{me.email}</div>
            </div>
          </div>
          <button
            className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-gray-50"
            onClick={() => {
              setOpen(false)
              navigate('/settings/security')
            }}
          >
            <ShieldCheck size={18} className="text-gray-500" /> Account &amp; security
          </button>
          <button className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-red-700 hover:bg-red-50" onClick={logout}>
            <LogOut size={18} /> Log out
          </button>
        </div>
      )}
    </div>
  )
}
