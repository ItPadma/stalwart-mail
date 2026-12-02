import { useEffect, useRef, useState } from 'react'

// Keeps a "busy" signal on for at least `ms`, so very fast refreshes are still visible.
export function useMinDuration(active: boolean, ms = 600) {
  const [shown, setShown] = useState(active)
  const startedAt = useRef(0)

  useEffect(() => {
    if (active) {
      startedAt.current = Date.now()
      setShown(true)
      return
    }
    const left = ms - (Date.now() - startedAt.current)
    if (left <= 0) {
      setShown(false)
      return
    }
    const t = window.setTimeout(() => setShown(false), left)
    return () => window.clearTimeout(t)
  }, [active, ms])

  return shown
}
