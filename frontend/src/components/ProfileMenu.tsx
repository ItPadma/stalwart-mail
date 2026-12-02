import { LogOut, ShieldCheck } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { OIDC } from '../config'
import { useMailApi } from '../hooks/useMailApi'
import Avatar from './Avatar'

// Avatar button -> small menu with name, email, account settings and log out
export default function ProfileMenu() {
  const { me, logout } = useMailApi()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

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

      {open && (
        <div className="absolute right-0 z-50 mt-2 w-72 overflow-hidden rounded-xl border bg-white text-gray-900 shadow-xl">
          <div className="flex items-center gap-3 border-b px-4 py-3">
            <Avatar name={me.name || me.email} />
            <div className="min-w-0">
              <div className="truncate font-semibold">{me.name}</div>
              <div className="truncate text-gray-500">{me.email}</div>
            </div>
          </div>
          <a
            href={`${OIDC.authority}/account`}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-3 px-4 py-2.5 hover:bg-gray-50"
            onClick={() => setOpen(false)}
          >
            <ShieldCheck size={18} className="text-brand-800" /> Account &amp; security
            <span className="ml-auto text-xs text-gray-400">password, 2FA</span>
          </a>
          <button className="flex w-full items-center gap-3 border-t px-4 py-2.5 text-left text-red-700 hover:bg-red-50" onClick={logout}>
            <LogOut size={18} /> Log out
          </button>
        </div>
      )}
    </div>
  )
}
