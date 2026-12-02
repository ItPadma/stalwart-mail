import { Navigate, Route, Routes } from 'react-router'
import { useAuth } from 'react-oidc-context'
import { NoticeProvider } from './hooks/useNotice'
import ComposePage from './pages/ComposePage'
import MailPage from './pages/MailPage'

export default function App() {
  const auth = useAuth()

  if (auth.isLoading) return <p className="p-6">Loading…</p>
  if (auth.error) return <p className="p-6 text-red-600">Login error: {auth.error.message}</p>
  if (!auth.isAuthenticated) {
    return (
      <div className="grid h-screen place-items-center">
        <button className="rounded bg-blue-600 px-4 py-2 text-white" onClick={() => auth.signinRedirect()}>
          Log in
        </button>
      </div>
    )
  }

  return (
    <NoticeProvider>
      <Routes>
        <Route path="/mail/:folder" element={<MailPage />} />
        <Route path="/mail/:folder/:emailId" element={<MailPage />} />
        <Route path="/compose" element={<ComposePage />} />
        <Route path="*" element={<Navigate to="/mail/inbox" replace />} />
      </Routes>
    </NoticeProvider>
  )
}
