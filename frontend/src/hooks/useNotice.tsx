import { createContext, useContext, useRef, useState, type ReactNode } from 'react'

// Green "done" message (hides after 4 seconds) and red error message (stays until closed).
const NOTICE_MS = 4000
type NoticeState = {
  notice: string
  error: string
  notify: (text: string) => void
  fail: (err: unknown) => void
  clear: () => void
}

const NoticeContext = createContext<NoticeState | null>(null)

export function NoticeProvider({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const timer = useRef<number | undefined>(undefined)
  const value: NoticeState = {
    notice,
    error,
    notify: (text) => {
      setError('')
      setNotice(text)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setNotice(''), NOTICE_MS)
    },
    fail: (err) => setError(err instanceof Error ? err.message : String(err)),
    clear: () => {
      setNotice('')
      setError('')
    },
  }
  return <NoticeContext.Provider value={value}>{children}</NoticeContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useNotice() {
  const ctx = useContext(NoticeContext)
  if (!ctx) throw new Error('useNotice must be used inside NoticeProvider')
  return ctx
}
