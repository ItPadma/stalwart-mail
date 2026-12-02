import { createContext, useContext, useState, type ReactNode } from 'react'

// Green "done" message and red error message shown under the header.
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
  const value: NoticeState = {
    notice,
    error,
    notify: (text) => {
      setError('')
      setNotice(text)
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
