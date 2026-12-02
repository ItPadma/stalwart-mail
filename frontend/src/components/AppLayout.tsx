import type { ReactNode } from 'react'
import { TEXT } from '../config'
import { useMailApi } from '../hooks/useMailApi'
import { useNotice } from '../hooks/useNotice'
import Sidebar from './Sidebar'

// Header + messages + folder list, around every mail screen.
export default function AppLayout({ children }: { children: ReactNode }) {
  const { me, logout, sessionError } = useMailApi()
  const { notice, error, clear } = useNotice()
  const shownError = error || (sessionError ? String(sessionError) : '')

  return (
    <div className="flex h-screen flex-col text-sm text-gray-900">
      <header className="flex items-center justify-between border-b px-4 py-2">
        <span className="font-semibold">{TEXT.appName}</span>
        <span className="flex items-center gap-3">
          <span className="text-gray-600">{me.email}</span>
          <button className="rounded border px-3 py-1 hover:bg-gray-100" onClick={logout}>
            Log out
          </button>
        </span>
      </header>

      {notice && (
        <div className="flex justify-between bg-green-50 px-4 py-2 text-green-700">
          {notice}
          <button onClick={clear}>✕</button>
        </div>
      )}
      {shownError && (
        <div className="flex justify-between bg-red-50 px-4 py-2 text-red-700">
          {shownError}
          <button onClick={clear}>✕</button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <Sidebar />
        {children}
      </div>
    </div>
  )
}
