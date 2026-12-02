import { ArrowLeft, Menu, Search } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { BRAND } from '../config'
import { useNotice } from '../hooks/useNotice'
import Notices from './Notices'
import ProfileMenu from './ProfileMenu'
import SearchBox from './SearchBox'
import Sidebar from './Sidebar'

// Header + messages + folder list, around every mail screen.
// Phone/tablet: folders open from the ☰ button. Laptop (lg and up): folders always visible.
// Phone: the search icon turns the whole header into a search bar.
export default function AppLayout({ children }: { children: ReactNode }) {
  const { clear } = useNotice()
  const [menuOpen, setMenuOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false) // phone only

  return (
    <div className="flex h-dvh flex-col bg-white text-sm text-gray-900">
      <header className="flex h-14 shrink-0 items-center gap-2 bg-brand-800 px-3 text-white">
        {searchOpen ? (
          // Phone search mode: ← + search field
          <>
            <button className="rounded p-1.5 hover:bg-white/10" aria-label="Close search" onClick={() => setSearchOpen(false)}>
              <ArrowLeft size={22} />
            </button>
            <div className="min-w-0 flex-1">
              <SearchBox autoFocus onDone={() => setSearchOpen(false)} />
            </div>
          </>
        ) : (
          <>
            <button className="rounded p-1.5 hover:bg-white/10 lg:hidden" aria-label="Folders" onClick={() => setMenuOpen(true)}>
              <Menu size={22} />
            </button>
            <img src={BRAND.logo} alt="" className="h-8 w-8 rounded" />
            <span className="truncate text-base font-semibold md:w-48 md:shrink-0">{BRAND.name}</span>

            <div className="mx-2 hidden max-w-xl flex-1 md:flex">
              <SearchBox />
            </div>
            {/* Right side: always pushed to the far right */}
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <button className="rounded p-1.5 hover:bg-white/10 md:hidden" aria-label="Search" onClick={() => setSearchOpen(true)}>
                <Search size={20} />
              </button>
              <ProfileMenu />
            </div>
          </>
        )}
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
