import { useEffect, type ReactNode } from 'react'
import { useAuth } from 'react-oidc-context'
import { Navigate, Route, Routes } from 'react-router'
import { BRAND } from './config'
import { ConfirmProvider } from './hooks/useConfirm'
import { NoticeProvider } from './hooks/useNotice'
import AdminAuditPage from './pages/AdminAuditPage'
import AdminBackupsPage from './pages/AdminBackupsPage'
import AdminQuarantinePage from './pages/AdminQuarantinePage'
import AdminSharedPage from './pages/AdminSharedPage'
import AdminStaffPage from './pages/AdminStaffPage'
import ComposePage from './pages/ComposePage'
import MailPage from './pages/MailPage'
import SearchPage from './pages/SearchPage'

// Blue screen with the logo, used while signing in (looks like the login page)
function BrandScreen({ children }: { children: ReactNode }) {
  return (
    <div className="grid h-dvh place-items-center bg-brand-800 p-6 text-white">
      <div className="flex w-full max-w-sm flex-col items-center gap-4 text-center">
        <img src={BRAND.logo} alt="" className="h-16 w-16 rounded-2xl bg-white p-1 shadow-lg" />
        <div className="text-xl font-semibold">{BRAND.name}</div>
        {children}
      </div>
    </div>
  )
}

export default function App() {
  const auth = useAuth()
  const needsLogin = !auth.isLoading && !auth.isAuthenticated && !auth.error && !auth.activeNavigator

  // Go straight to the login page (no extra "Sign in" click)
  useEffect(() => {
    if (needsLogin) auth.signinRedirect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsLogin])

  if (auth.error) {
    return (
      <BrandScreen>
        <p className="text-brand-100">Sign-in failed: {auth.error.message}</p>
        <button className="w-full rounded-lg bg-white px-4 py-2.5 font-medium text-brand-800 hover:bg-brand-50" onClick={() => auth.signinRedirect()}>
          Try again
        </button>
      </BrandScreen>
    )
  }

  if (!auth.isAuthenticated) {
    return (
      <BrandScreen>
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-white/30 border-t-white" aria-label="Loading" />
      </BrandScreen>
    )
  }

  return (
    <NoticeProvider>
      <ConfirmProvider>
      <Routes>
        <Route path="/mail/:folder" element={<MailPage />} />
        <Route path="/mail/:folder/:emailId" element={<MailPage />} />
        <Route path="/shared/:account/:folder" element={<MailPage />} />
        <Route path="/shared/:account/:folder/:emailId" element={<MailPage />} />
        <Route path="/search" element={<SearchPage />} />
        <Route path="/search/:emailId" element={<SearchPage />} />
        <Route path="/compose" element={<ComposePage />} />
        <Route path="/admin/staff" element={<AdminStaffPage />} />
        <Route path="/admin/shared" element={<AdminSharedPage />} />
        <Route path="/admin/quarantine" element={<AdminQuarantinePage />} />
        <Route path="/admin/backups" element={<AdminBackupsPage />} />
        <Route path="/admin/audit" element={<AdminAuditPage />} />
        <Route path="*" element={<Navigate to="/mail/inbox" replace />} />
      </Routes>
      </ConfirmProvider>
    </NoticeProvider>
  )
}
