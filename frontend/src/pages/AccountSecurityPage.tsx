import { useQuery, useQueryClient } from '@tanstack/react-query'
import { KeyRound, Mail, ShieldCheck } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { useAuth } from 'react-oidc-context'
import { adminApi } from '../api/admin'
import AppLayout from '../components/AppLayout'
import AppPasswordsCard from '../components/AppPasswordsCard'
import { OWN_DOMAIN } from '../config'
import { useConfirm } from '../hooks/useConfirm'
import { useNotice } from '../hooks/useNotice'

// Account & security, for everyone: change password, recovery email (for "Forgot password"), app passwords (phones, Outlook).
const card = 'rounded-xl bg-white p-5 shadow-sm ring-1 ring-black/5'
const field = 'w-full rounded-xl bg-gray-50 px-3 py-2.5 outline-none ring-1 ring-gray-200 focus:bg-white focus:ring-2 focus:ring-brand-200'
const primary = 'rounded-full bg-brand-800 px-5 py-2.5 font-medium text-white hover:bg-brand-900 disabled:opacity-40'
const secondary = 'rounded-full px-4 py-2.5 text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50'

export default function AccountSecurityPage() {
  const auth = useAuth()
  const token = useRef('')
  token.current = auth.user?.access_token ?? ''
  const qc = useQueryClient()
  const { notify, fail } = useNotice()
  const confirm = useConfirm()
  const { data, isLoading } = useQuery({ queryKey: ['account', 'security'], queryFn: () => adminApi.mySecurity(token.current) })

  // step 1: type the address -> code sent; step 2: type the code
  const [editing, setEditing] = useState(false)
  const [email, setEmail] = useState('')
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)

  const reset = () => {
    setEditing(false)
    setEmail('')
    setSentTo(null)
    setCode('')
  }

  async function step(run: () => Promise<void>) {
    setBusy(true)
    try {
      await run()
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const sendCode = (e: FormEvent) => {
    e.preventDefault()
    void step(async () => setSentTo((await adminApi.sendRecoveryCode(token.current, email.trim())).sentTo))
  }
  const verify = (e: FormEvent) => {
    e.preventDefault()
    void step(async () => {
      await adminApi.verifyRecoveryCode(token.current, code.trim())
      await qc.invalidateQueries({ queryKey: ['account', 'security'] })
      notify('Recovery email saved')
      reset()
    })
  }

  return (
    <AppLayout>
      <article className="min-w-0 flex-1 overflow-y-auto bg-gray-50 p-4 md:p-6">
        <div className="mx-auto max-w-2xl animate-fade-up space-y-4">
          <div className="flex items-center gap-3">
            <ShieldCheck size={24} className="text-brand-800" />
            <h1 className="text-xl font-semibold">Account &amp; security</h1>
          </div>

          <section className={card}>
            <h2 className="mb-1 flex items-center gap-2 font-semibold">
              <KeyRound size={18} className="text-gray-500" /> Password
            </h2>
            <p className="mb-3 text-sm text-gray-600">At least 10 characters. After changing it, sign in again on your other devices.</p>
            <button className={secondary} onClick={() => auth.signinRedirect({ extraQueryParams: { kc_action: 'UPDATE_PASSWORD' } })}>
              Change password
            </button>
          </section>

          <section className={card}>
            <h2 className="mb-1 flex items-center gap-2 font-semibold">
              <Mail size={18} className="text-gray-500" /> Recovery email
            </h2>
            <p className="mb-3 text-sm text-gray-600">
              A personal address (for example Gmail). If you forget your password, "Forgot password?" on the sign-in page sends a reset link there. Without it, only the IT helpdesk can reset
              your password.
            </p>

            {isLoading ? (
              <div className="h-10 animate-pulse rounded-xl bg-gray-100" />
            ) : !editing ? (
              <div className="flex flex-wrap items-center gap-3">
                <span className={`flex-1 ${data?.recoveryEmail ? 'font-medium' : 'text-amber-700'}`}>{data?.recoveryEmail ?? 'Not set yet'}</span>
                <button className={secondary} onClick={() => setEditing(true)}>
                  {data?.recoveryEmail ? 'Change' : 'Add'}
                </button>
                {data?.recoveryEmail && (
                  <button
                    className="rounded-full px-4 py-2.5 text-red-700 hover:bg-red-50"
                    onClick={async () => {
                      const ok = await confirm({
                        title: 'Remove the recovery email?',
                        message: 'Without it, "Forgot password?" can\'t help you: only the IT helpdesk can reset your password.',
                        confirmText: 'Remove',
                        danger: true,
                      })
                      if (ok)
                        await step(async () => {
                          await adminApi.removeRecoveryEmail(token.current)
                          await qc.invalidateQueries({ queryKey: ['account', 'security'] })
                          notify('Recovery email removed')
                        })
                    }}
                  >
                    Remove
                  </button>
                )}
              </div>
            ) : !sentTo ? (
              <form onSubmit={sendCode} className="space-y-3">
                <input type="email" className={field} placeholder="name@gmail.com" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
                <p className="text-xs text-gray-500">Not a @{OWN_DOMAIN} address: you need it when you can't sign in here. We send a 6-digit code to check it's yours.</p>
                <div className="flex justify-end gap-2">
                  <button type="button" className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={reset}>
                    Cancel
                  </button>
                  <button className={primary} disabled={busy || !email.includes('@')}>
                    {busy ? 'Sending…' : 'Send code'}
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={verify} className="space-y-3">
                <p className="text-sm text-gray-700">
                  We sent a 6-digit code to <b>{sentTo}</b>. It works for 15 minutes.
                </p>
                <input
                  className={`${field} text-center text-2xl tracking-[0.5em]`}
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="······"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                  autoFocus
                  aria-label="Code from the email"
                />
                <div className="flex flex-wrap justify-end gap-2">
                  <button type="button" className="mr-auto rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={() => setSentTo(null)}>
                    Use another address
                  </button>
                  <button type="button" className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={reset}>
                    Cancel
                  </button>
                  <button className={primary} disabled={busy || code.length !== 6}>
                    {busy ? 'Checking…' : 'Confirm'}
                  </button>
                </div>
              </form>
            )}
          </section>

          <AppPasswordsCard getToken={() => token.current} />
        </div>
      </article>
    </AppLayout>
  )
}
