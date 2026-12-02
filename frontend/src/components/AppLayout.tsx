import { LogOut, Menu } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { BRAND } from '../config'
import { useMailApi } from '../hooks/useMailApi'
import { useNotice } from '../hooks/useNotice'
import Avatar from './Avatar'
import Notices from './Notices'
import Sidebar from './Sidebar'

// Header + messages + folder list, around every mail screen.
// Phone/tablet: folders open from the ☰ button. Laptop (lg and up): folders always visible.
export default function AppLayout({ children }: { children: ReactNode }) {
  const { me, logout } = useMailApi()
  const { clear } = useNotice()
  const [menuOpen, setMenuOpen] = useState(false)

  return (
    <div className="flex h-dvh flex-col bg-white text-sm text-gray-900">
      <header className="flex items-center justify-between gap-2 bg-brand-800 px-3 py-2 text-white">
        <span className="flex min-w-0 items-center gap-2">
          <button className="rounded p-1.5 hover:bg-white/10 lg:hidden" aria-label="Folders" onClick={() => setMenuOpen(true)}>
            <Menu size={22} />
          </button>
          <img src={BRAND.logo} alt="" className="h-8 w-8 rounded" />
          <span className="truncate text-base font-semibold">{BRAND.name}</span>
        </span>
        <span className="flex min-w-0 items-center gap-2">
          <span className="hidden truncate text-brand-100 sm:inline">{me.email}</span>
          <Avatar name={me.name || me.email} size="sm" />
          <button className="flex items-center gap-1 rounded px-2 py-1.5 hover:bg-white/10" onClick={logout} title="Log out">
            <LogOut size={18} />
            <span className="hidden md:inline">Log out</span>
          </button>
        </span>
      </header>

      <Notices />

      <div className="flex min-h-0 flex-1">
        {/* Laptop: fixed column */}
        <div className="hidden lg:flex">
          <Sidebar />
        </div>

        {/* Phone/tablet: slide-in drawer */}
        {menuOpen && (
          <div className="fixed inset-0 z-40 flex lg:hidden">
            <div className="flex h-full shadow-xl">
              <Sidebar
                onNavigate={() => {
                  setMenuOpen(false)
                  clear()
                }}
              />
            </div>
            <button className="flex-1 bg-black/30" aria-label="Close folders" onClick={() => setMenuOpen(false)} />
          </div>
        )}

        {children}
      </div>
    </div>
  )
}
