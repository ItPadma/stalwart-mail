import { useEffect, useState } from 'react'

// Keeps something on screen while it animates out.
// mounted = render it; visible = use the "open" styles (switch on one frame later, so the opening animates too)
export function usePresence(open: boolean, ms = 200) {
  const [mounted, setMounted] = useState(open)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (open) {
      setMounted(true)
      let id2 = 0
      const id1 = requestAnimationFrame(() => (id2 = requestAnimationFrame(() => setVisible(true))))
      return () => {
        cancelAnimationFrame(id1)
        cancelAnimationFrame(id2)
      }
    }
    setVisible(false)
    const t = window.setTimeout(() => setMounted(false), ms)
    return () => window.clearTimeout(t)
  }, [open, ms])

  return { mounted, visible }
}
