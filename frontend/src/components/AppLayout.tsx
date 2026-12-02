import { ArrowLeft, Menu, Search } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { MobileBarContext } from '../hooks/useMobileBar'
import { usePresence } from '../hooks/usePresence'
import { BRAND } from '../config'
import { useNotice } from '../hooks/useNotice'
import Notices from './Notices'
import OfflineBar from './OfflineBar'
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
  const [barTarget, setBarTarget] = useState<HTMLDivElement | null>(null)
  const [barActive, setBarActive] = useState(false) // an opened email uses the phone top bar
  const drawer = usePresence(menuOpen, 220)

  // Phone search bar: close it when the screen becomes tablet/laptop size (the normal search box shows there)
  useEffect(() => {
    const wide = window.matchMedia('(min-width: 768px)')
    const onChange = () => wide.matches && setSearchOpen(false)
    wide.addEventListener('change', onChange)
    return () => wide.removeEventListener('change', onChange)
  }, [])

  return (
    <MobileBarContext.Provider value={{ target: barTarget, setActive: setBarActive }}>
    <div className="flex h-dvh flex-col bg-white text-sm text-gray-900">
      <header className="flex h-14 shrink-0 items-center gap-2 bg-brand-800 px-3 text-white">
        {searchOpen ? (
          // Phone search mode: ← + search field
          <div className="flex min-w-0 flex-1 animate-fade-in items-center gap-2">
            <button className="rounded p-1.5 hover:bg-white/10" aria-label="Close search" onClick={() => setSearchOpen(false)}>
              <ArrowLeft size={22} />
            </button>
            <div className="min-w-0 flex-1">
              <SearchBox autoFocus onDone={() => setSearchOpen(false)} />
            </div>
          </div>
        ) : (
          <div className={`min-w-0 flex-1 items-center gap-2 ${barActive ? 'hidden md:flex' : 'flex'}`}>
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
          </div>
        )}
        {/* Phone: an opened email puts its actions here (← delete read more) */}
        <div ref={setBarTarget} className={!searchOpen && barActive ? 'flex min-w-0 flex-1 items-center gap-1 md:hidden' : 'hidden'} />
      </header>

      <OfflineBar />
      <Notices />

      <div className="flex min-h-0 flex-1">
        {/* Laptop: fixed column */}
        <div className="hidden lg:flex">
          <Sidebar />
        </div>

        {/* Phone/tablet: slide-in drawer (animates in and out) */}
        {drawer.mounted && (
          <div className="fixed inset-0 z-40 flex lg:hidden">
            <div className={`flex h-full shadow-xl transition-transform duration-200 ease-out ${drawer.visible ? 'translate-x-0' : '-translate-x-full'}`}>
              <Sidebar
                onNavigate={() => {
                  setMenuOpen(false)
                  clear()
                }}
              />
            </div>
            <button
              className={`flex-1 bg-black/30 transition-opacity duration-200 ${drawer.visible ? 'opacity-100' : 'opacity-0'}`}
              aria-label="Close folders"
              onClick={() => setMenuOpen(false)}
            />
          </div>
        )}

        {children}
      </div>
    </div>
    </MobileBarContext.Provider>
  )
}
