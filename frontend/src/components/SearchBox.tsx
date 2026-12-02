import { Search, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router'

// Search field. Enter = go to /search?q=…
export default function SearchBox({ autoFocus, onDone }: { autoFocus?: boolean; onDone?: () => void }) {
  const [params] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const current = location.pathname.startsWith('/search') ? params.get('q') ?? '' : ''
  const [value, setValue] = useState(current)

  useEffect(() => setValue(current), [current])

  return (
    <form
      role="search"
      className="flex w-full items-center gap-2 rounded-lg bg-white/15 px-3 py-1.5 text-white focus-within:bg-white focus-within:text-gray-900"
      onSubmit={(e) => {
        e.preventDefault()
        const q = value.trim()
        if (!q) return
        navigate(`/search?q=${encodeURIComponent(q)}`)
        onDone?.()
      }}
    >
      <Search size={16} className="shrink-0 opacity-80" />
      <input
        autoFocus={autoFocus}
        className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-current placeholder:opacity-70"
        placeholder="Search mail   (from:  subject:  has:attachment)"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      {value && (
        <button type="button" aria-label="Clear" onClick={() => setValue('')}>
          <X size={16} />
        </button>
      )}
    </form>
  )
}
