import { useEffect, useRef, useState, type ReactNode } from 'react'
import { usePresence } from '../hooks/usePresence'

export type MenuItem = { header: string } | { label: string; icon?: ReactNode; onClick: () => void; danger?: boolean }

// Small drop-down menu (closes on outside click or Escape)
export default function Menu({ trigger, title, items, onDark }: { trigger: ReactNode; title: string; items: MenuItem[]; onDark?: boolean }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const { mounted, visible } = usePresence(open, 150)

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
      <button
        title={title}
        aria-label={title}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={`inline-flex h-10 w-10 items-center justify-center rounded-full ${onDark ? 'text-white hover:bg-white/15' : 'text-gray-700 hover:bg-gray-100'}`}
      >
        {trigger}
      </button>
      {mounted && (
        <div
          className={`absolute right-0 z-50 mt-1 max-h-80 w-56 origin-top-right overflow-y-auto rounded-xl bg-white py-1 shadow-xl ring-1 ring-black/5 transition duration-150 ease-out ${
            visible ? 'scale-100 opacity-100' : 'pointer-events-none scale-95 opacity-0'
          }`}
        >
          {items.map((it, i) =>
            'header' in it ? (
              <div key={i} className="px-4 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-gray-400">
                {it.header}
              </div>
            ) : (
              <button
                key={i}
                className={`flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-gray-50 ${it.danger ? 'text-red-700' : 'text-gray-800'}`}
                onClick={() => {
                  setOpen(false)
                  it.onClick()
                }}
              >
                {it.icon}
                {it.label}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  )
}
