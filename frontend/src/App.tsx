import { useEffect, type ReactNode } from 'react'
import { Capacitor } from '@capacitor/core'
import { StatusBar, Style } from '@capacitor/status-bar'
import { useAuth } from 'react-oidc-context'
import { Navigate, Route, Routes, useLocation } from 'react-router'
import { BRAND } from './config'
import RecoveryPrompt from './components/RecoveryPrompt'
import Reminders from './components/calendar/Reminders'
import { ConfirmProvider } from './hooks/useConfirm'
import { NoticeProvider } from './hooks/useNotice'
import AccountSecurityPage from './pages/AccountSecurityPage'
import AdminArchivePage from './pages/AdminArchivePage'
import AdminAuditPage from './pages/AdminAuditPage'
import AdminMonitoringPage from './pages/AdminMonitoringPage'
import AdminBackupsPage from './pages/AdminBackupsPage'
import AdminQuarantinePage from './pages/AdminQuarantinePage'
import AdminSharedPage from './pages/AdminSharedPage'
import AdminStaffPage from './pages/AdminStaffPage'
import AdminHolidaysPage from './pages/AdminHolidaysPage'
import AdminMeetPage from './pages/AdminMeetPage'
import AdminTermsPage from './pages/AdminTermsPage'
import CalendarPage from './pages/CalendarPage'
import ComposePage from './pages/ComposePage'
import MailPage from './pages/MailPage'
import MeetPage from './pages/MeetPage'
import SearchPage from './pages/SearchPage'
import { ForgotPasswordPage, ResetPasswordPage } from './pages/PasswordPages'
import TermsPage from './pages/TermsPage'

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

export const RETURN_KEY = 'login.return-to' // read back in auth/oidc.ts after the login

// Pages that work without signing in (forgot password & terms)
const PUBLIC = ['/forgot-password', '/reset-password', '/terms']

export default function App() {
  const auth = useAuth()
  const { pathname } = useLocation()
  const isPublic = PUBLIC.includes(pathname.replace(/\/+$/, ''))
  const needsLogin = !isPublic && !auth.isLoading && !auth.isAuthenticated && !auth.error && !auth.activeNavigator

  // Native Android polish: brand status bar (hardware Back is handled natively in MainActivity.java)
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return
    void StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {})
    void StatusBar.setBackgroundColor({ color: '#1e40af' }).catch(() => {})
    void StatusBar.setStyle({ style: Style.Dark }).catch(() => {})
  }, [])

  // Go straight to the login page (no extra "Sign in" click)
  useEffect(() => {
    if (!needsLogin) return
    // remember where the person was going (e.g. a meeting link in an email), to return there after login;
    // kept in this tab's storage too, in case the login answer comes back without it
    const returnTo = window.location.pathname + window.location.search
    try {
      if (returnTo !== '/') sessionStorage.setItem(RETURN_KEY, returnTo)
    } catch {
      /* private mode */
    }
    auth.signinRedirect({ state: { returnTo } })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsLogin])


  if (isPublic) {
    return (
      <Routes>
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/terms" element={<TermsPage />} />
      </Routes>
    )
  }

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
        <Route path="/calendar" element={<CalendarPage />} />
        <Route path="/meet" element={<MeetPage />} />
        <Route path="/admin/holidays" element={<AdminHolidaysPage />} />
        <Route path="/admin/staff" element={<AdminStaffPage />} />
        <Route path="/admin/shared" element={<AdminSharedPage />} />
        <Route path="/admin/quarantine" element={<AdminQuarantinePage />} />
        <Route path="/admin/backups" element={<AdminBackupsPage />} />
        <Route path="/admin/archive" element={<AdminArchivePage />} />
        <Route path="/admin/audit" element={<AdminAuditPage />} />
        <Route path="/admin/meet" element={<AdminMeetPage />} />
        <Route path="/admin/terms" element={<AdminTermsPage />} />
        <Route path="/admin/monitoring" element={<AdminMonitoringPage />} />
        <Route path="/settings/security" element={<AccountSecurityPage />} />
        <Route path="*" element={<Navigate to="/mail/inbox" replace />} />
      </Routes>
      <RecoveryPrompt />
      <Reminders />
      </ConfirmProvider>
    </NoticeProvider>
  )
}
