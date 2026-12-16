import { CheckCircle2, ShieldAlert, Mail } from 'lucide-react'
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { useAuth } from 'react-oidc-context'
import { useSearchParams } from 'react-router'
import { publicApi, type ForgotResult } from '../api/admin'
import { BRAND } from '../config'

// "Forgot password" and "Reset password": shown WITHOUT signing in (the person can't sign in).
// Same blue look as the login page.
const MIN = 10
const input = 'block w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-base outline-none focus:border-brand-600 focus:ring-2 focus:ring-brand-100'
const button = 'w-full rounded-lg bg-brand-800 px-4 py-2.5 font-medium text-white transition hover:bg-brand-900 disabled:opacity-50'

function Frame({ title, children }: { title: string; children: ReactNode }) {
  useEffect(() => {
    document.title = `${title} · ${BRAND.name}`
  }, [title])
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-brand-800 px-4 py-8">
      <div className="mb-6 flex flex-col items-center gap-3 text-white">
        <img src={BRAND.logo} alt="" className="h-16 w-16 rounded-2xl bg-white p-1 shadow-lg" />
        <div className="text-center text-xl font-semibold">{BRAND.name}</div>
      </div>
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl sm:p-8">
        <h1 className="mb-4 text-center text-xl font-semibold text-gray-900">{title}</h1>
        {children}
      </div>
    </div>
  )
}

function BackToSignIn() {
  const auth = useAuth()
  return (
    <button type="button" className="mt-4 w-full text-center text-sm text-brand-800 hover:underline" onClick={() => auth.signinRedirect()}>
      Back to sign in
    </button>
  )
}

export function ForgotPasswordPage() {
  const [login, setLogin] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ForgotResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setResult(null)
    try {
      const r = await publicApi.forgot(login.trim())
      if (r.status === 'not-found') setError('There is no account with that username. Check the spelling and try again.')
      else setResult(r)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const askAdmin = (why: string) => (
    <div className="space-y-3 text-gray-700">
      <p className="flex gap-2">
        <ShieldAlert size={20} className="mt-0.5 shrink-0 text-amber-600" />
        <span>{why}</span>
      </p>
      <p className="text-sm text-gray-500">Ask your administrator (IT helpdesk) to reset your password. After you sign in, add a recovery email in Account &amp; security so you can do this yourself next time.</p>
      <BackToSignIn />
    </div>
  )

  return (
    <Frame title="Forgot password">
      {result?.status === 'accepted' ? (
        <div className="space-y-3 text-gray-700">
          <p className="flex gap-2">
            <Mail size={20} className="mt-0.5 shrink-0 text-brand-800" />
            <span>
              If that account is active and has a recovery email, we sent a password reset link. It works once, for 30 minutes.
            </span>
          </p>
          <p className="text-sm text-gray-500">Nothing after a few minutes? Check your personal inbox&apos;s spam folder, or ask IT helpdesk to reset your password.</p>
          <BackToSignIn />
        </div>
      ) : result?.status === 'sent' ? (
        <div className="space-y-3 text-gray-700">
          <p className="flex gap-2">
            <Mail size={20} className="mt-0.5 shrink-0 text-brand-800" />
            <span>
              A link to reset your password was sent to <b>{result.sentTo}</b>. It works once, for 30 minutes.
            </span>
          </p>
          <p className="text-sm text-gray-500">Nothing after a few minutes? Check the spam folder of that inbox.</p>
          <BackToSignIn />
        </div>
      ) : result?.status === 'no-recovery' ? (
        askAdmin('This account has no recovery email, so a reset link cannot be sent.')
      ) : result?.status === 'disabled' ? (
        askAdmin('This account is disabled.')
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <p className="text-sm text-gray-600">Type your username or work email. We send a reset link to the recovery email of that account.</p>
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-gray-700">Username or work email</span>
            <input className={input} value={login} onChange={(e) => setLogin(e.target.value)} autoFocus autoComplete="username" />
          </label>
          {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <button className={button} disabled={busy || !login.trim()}>
            {busy ? 'Sending…' : 'Send reset link'}
          </button>
          <BackToSignIn />
        </form>
      )}
    </Frame>
  )
}

export function ResetPasswordPage() {
  const [params] = useSearchParams()
  const token = params.get('token') ?? ''
  const [state, setState] = useState<'checking' | 'valid' | 'invalid' | 'done'>('checking')
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const auth = useAuth()

  useEffect(() => {
    if (!token) return setState('invalid')
    publicApi
      .checkReset(token)
      .then((r) => {
        setState(r.valid ? 'valid' : 'invalid')
      })
      .catch(() => setState('invalid'))
  }, [token])

  const problem = pw.length > 0 && pw.length < MIN ? `At least ${MIN} characters (${pw.length} now).` : pw2.length > 0 && pw !== pw2 ? 'The two passwords are not the same.' : null

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (problem || pw.length < MIN) return
    setBusy(true)
    setError(null)
    try {
      await publicApi.reset(token, pw)
      setState('done')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Frame title={state === 'invalid' ? 'Link expired' : 'Create a new password'}>
      {state === 'checking' && <div className="mx-auto h-8 w-8 animate-spin rounded-full border-4 border-brand-100 border-t-brand-800" aria-label="Checking the link" />}
      {state === 'invalid' && (
        <div className="space-y-3 text-gray-700">
          <p className="text-center">This link has expired.</p>
          <button className={button} onClick={() => auth.signinRedirect()}>
            Back to sign in
          </button>
        </div>
      )}
      {state === 'done' && (
        <div className="space-y-4 text-gray-700">
          <p className="flex gap-2">
            <CheckCircle2 size={20} className="mt-0.5 shrink-0 text-green-600" />
            <span>Your password is changed. You were signed out on your other devices: sign in again there with the new password.</span>
          </p>
          <button className={button} onClick={() => auth.signinRedirect()}>
            Sign in
          </button>
        </div>
      )}
      {state === 'valid' && (
        <form onSubmit={submit} className="space-y-4">
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-gray-700">New password</span>
            <input type="password" className={input} value={pw} onChange={(e) => setPw(e.target.value)} autoFocus autoComplete="new-password" />
            <span className="mt-1 block text-xs text-gray-500">At least {MIN} characters. A short sentence is easy to remember and hard to guess.</span>
          </label>
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-gray-700">Re-type new password</span>
            <input type="password" className={input} value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" />
          </label>
          {(problem || error) && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{problem ?? error}</p>}
          <button className={button} disabled={busy || !!problem || pw.length < MIN || pw !== pw2}>
            {busy ? 'Saving…' : 'Save new password'}
          </button>
        </form>
      )}
    </Frame>
  )
}
