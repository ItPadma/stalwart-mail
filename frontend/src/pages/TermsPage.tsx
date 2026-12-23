import { ArrowLeft, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useAuth } from 'react-oidc-context'
import { Link, useSearchParams } from 'react-router'
import { publicApi, type TermsDoc } from '../api/admin'
import { BRAND, MEET_URL } from '../config'

// Public Terms & Conditions page (linked from the Keycloak sign-in screen and Meet landing page).
// Supports ?preview=1 (Admin preview) and ?from=meet ("Back to Meet"). Strictly read-only.
export default function TermsPage() {
  const auth = useAuth()
  const [params] = useSearchParams()
  const isPreview = params.get('preview') === '1'
  const fromMeet = params.get('from') === 'meet'
  const [doc, setDoc] = useState<TermsDoc | null>(null)
  const [loadError, setLoadError] = useState('')

  useEffect(() => {
    publicApi
      .terms()
      .then(setDoc)
      .catch((e) => setLoadError(e instanceof Error ? e.message : String(e)))
  }, [])

  return (
    <div className="flex min-h-dvh flex-col items-center bg-brand-800 px-4 py-8">
      <div className="mb-6 flex flex-col items-center gap-3 text-white">
        <img src={BRAND.logo} alt="" className="h-14 w-14 rounded-2xl bg-white p-1 shadow-lg" />
        <div className="text-center text-xl font-semibold">{BRAND.name}</div>
      </div>

      <div className="w-full max-w-2xl rounded-2xl bg-white p-6 shadow-xl sm:p-8">
        <div className="mb-5 flex items-center justify-between gap-2 border-b border-gray-100 pb-4">
          {isPreview ? (
            <>
              <span className="inline-flex items-center rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 ring-1 ring-amber-200">
                Preview mode
              </span>
              <button
                type="button"
                onClick={() => window.close()}
                className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium text-gray-600 hover:bg-gray-100"
              >
                <X size={16} /> Close preview
              </button>
            </>
          ) : fromMeet ? (
            <a href={MEET_URL} className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-800 hover:underline">
              <ArrowLeft size={16} /> Back to Meet
            </a>
          ) : auth.isAuthenticated ? (
            <Link to="/mail/inbox" className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-800 hover:underline">
              <ArrowLeft size={16} /> Back to mail
            </Link>
          ) : (
            <a href="/" className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-800 hover:underline">
              <ArrowLeft size={16} /> Back to sign in
            </a>
          )}
        </div>

        {loadError ? (
          <p className="rounded-xl bg-red-50 p-4 text-sm text-red-700">{loadError}</p>
        ) : !doc ? (
          <div className="space-y-3 py-6">
            <div className="h-6 w-2/3 animate-pulse rounded bg-gray-100" />
            <div className="h-4 w-full animate-pulse rounded bg-gray-100" />
            <div className="h-4 w-5/6 animate-pulse rounded bg-gray-100" />
          </div>
        ) : (
          <div>
            <h1 className="text-2xl font-semibold text-gray-900">{doc.title}</h1>
            {doc.updatedAt && (
              <p className="mt-1 text-xs text-gray-400">
                Last updated {new Date(doc.updatedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}
              </p>
            )}
            <div className="mt-5 whitespace-pre-wrap text-sm leading-relaxed text-gray-700">{doc.content}</div>
          </div>
        )}
      </div>

      <p className="mt-6 text-center text-xs text-brand-100">
        © {new Date().getFullYear()} {BRAND.name}
      </p>
    </div>
  )
}
