import { useQuery } from '@tanstack/react-query'
import { ShieldAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useAuth } from 'react-oidc-context'
import { useLocation, useNavigate } from 'react-router'
import { adminApi } from '../api/admin'
import Dialog from './Dialog'

// After signing in: "Add a recovery email" pop-up for people who have none.
// Shown once per sign-in (Keycloak session), not again on page refresh or a new tab. "Skip" closes it until the next sign-in.
const KEY = 'recovery-prompt-session'

const seen = () => {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null
  }
}
const remember = (session: string) => {
  try {
    localStorage.setItem(KEY, session)
  } catch {
    /* private mode: it just shows again next time */
  }
}

export default function RecoveryPrompt() {
  const auth = useAuth()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const session = String(auth.user?.profile.sid ?? auth.user?.session_state ?? '')
  const token = auth.user?.access_token ?? ''
  const fresh = !!session && seen() !== session
  const { data } = useQuery({ queryKey: ['account', 'security'], queryFn: () => adminApi.mySecurity(token), enabled: fresh && !!token })
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!fresh || !data) return
    if (data.recoveryEmail || pathname.startsWith('/settings/security')) return remember(session) // nothing to ask
    setOpen(true)
  }, [fresh, data, pathname, session])

  const close = () => {
    remember(session)
    setOpen(false)
  }

  return (
    <Dialog open={open} title="Add a recovery email" onClose={close}>
      <div className="space-y-4 text-gray-700">
        <p className="flex gap-3">
          <ShieldAlert size={22} className="mt-0.5 shrink-0 text-amber-600" />
          <span>Your account has no recovery email. Without one, you can't reset a forgotten password yourself and must ask the administrator.</span>
        </p>
        <p className="text-sm text-gray-500">Use a personal address (e.g. Gmail). It takes about a minute.</p>
        <div className="flex justify-end gap-2 pt-1">
          <button className="rounded-full px-4 py-2.5 text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50" onClick={close}>
            Skip for now
          </button>
          <button
            className="rounded-full bg-brand-800 px-5 py-2.5 font-medium text-white hover:bg-brand-900"
            onClick={() => {
              close()
              navigate('/settings/security')
            }}
          >
            Set up now
          </button>
        </div>
      </div>
    </Dialog>
  )
}
