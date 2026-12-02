import { Navigate, Route, Routes } from 'react-router'
import { useAuth } from 'react-oidc-context'
import { BRAND } from './config'
import { NoticeProvider } from './hooks/useNotice'
import ComposePage from './pages/ComposePage'
import MailPage from './pages/MailPage'

export default function App() {
  const auth = useAuth()

  if (auth.isLoading) return <p className="p-6">Loading…</p>
  if (auth.error) return <p className="p-6 text-red-600">Login error: {auth.error.message}</p>
  if (!auth.isAuthenticated) {
    return (
      <div className="grid h-dvh place-items-center bg-brand-800 p-6">
        <div className="flex w-full max-w-sm flex-col items-center gap-4 rounded-2xl bg-white p-8 text-center shadow-xl">
          <img src={BRAND.logo} alt="" className="h-16 w-16" />
          <h1 className="text-xl font-semibold">{BRAND.name}</h1>
          <p className="text-sm text-gray-500">Sign in to read and send your email.</p>
          <button className="w-full rounded-lg bg-brand-800 px-4 py-2.5 font-medium text-white hover:bg-brand-900" onClick={() => auth.signinRedirect()}>
            Sign in
          </button>
        </div>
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
