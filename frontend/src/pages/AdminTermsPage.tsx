import { Check, ExternalLink, ScrollText } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { useAuth } from 'react-oidc-context'
import { Navigate } from 'react-router'
import { adminApi, publicApi, type TermsDoc } from '../api/admin'
import AppLayout from '../components/AppLayout'
import { useNotice } from '../hooks/useNotice'
import { useRoles } from '../hooks/useRoles'

// Admin › Terms & Conditions (Super Admin only): edit the Terms shown on the sign-in page live.
export default function AdminTermsPage() {
  const auth = useAuth()
  const roles = useRoles()
  const { notify, fail } = useNotice()
  const isSuperAdmin = roles.includes('mail-super-admin')

  const [doc, setDoc] = useState<TermsDoc | null>(null)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    publicApi
      .terms()
      .then((d) => {
        setDoc(d)
        setTitle(d.title)
        setContent(d.content)
      })
      .catch(fail)
      .finally(() => setLoading(false))
  }, [fail])

  if (!isSuperAdmin) return <Navigate to="/mail/inbox" replace />

  const dirty = !!doc && (title.trim() !== doc.title || content.trim() !== doc.content)

  async function save(e: FormEvent) {
    e.preventDefault()
    if (!auth.user?.access_token) return
    setSaving(true)
    try {
      const updated = await adminApi.saveTerms(auth.user.access_token, { title, content })
      setDoc(updated)
      setTitle(updated.title)
      setContent(updated.content)
      notify('Saved')
    } catch (err) {
      fail(err)
    } finally {
      setSaving(false)
    }
  }

  return (
    <AppLayout>
      <div className="min-w-0 flex-1 overflow-y-auto bg-gray-50 p-4 md:p-6">
        <div className="mx-auto max-w-3xl space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="flex items-center gap-2 text-2xl font-semibold text-gray-900">
                <ScrollText size={24} className="text-brand-800" /> Terms &amp; Conditions
              </h1>
              <p className="mt-1 text-sm text-gray-500">
                Shown on the sign-in screen before users log in. Changes take effect right away.
              </p>
            </div>
            <a
              href="/terms?preview=1"
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-white px-4 py-2 text-sm font-medium text-gray-700 shadow-sm hover:bg-gray-50"
            >
              <ExternalLink size={15} /> Preview public page
            </a>
          </div>

          <div className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-black/5 sm:p-6">
            {loading ? (
              <div className="space-y-3 py-4">
                <div className="h-10 w-2/3 animate-pulse rounded-xl bg-gray-100" />
                <div className="h-64 w-full animate-pulse rounded-xl bg-gray-100" />
              </div>
            ) : (
              <form onSubmit={save} className="space-y-4">
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium text-gray-500">Title</span>
                  <input
                    type="text"
                    required
                    maxLength={120}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="w-full rounded-xl bg-gray-50 px-3.5 py-2.5 text-base font-semibold outline-none ring-1 ring-gray-200 focus:bg-white focus:ring-2 focus:ring-brand-200"
                  />
                </label>

                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium text-gray-500">
                    Content (plain text; blank lines separate sections)
                  </span>
                  <textarea
                    required
                    rows={18}
                    maxLength={40000}
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                    className="w-full rounded-xl bg-gray-50 px-3.5 py-3 text-sm leading-relaxed outline-none ring-1 ring-gray-200 focus:bg-white focus:ring-2 focus:ring-brand-200"
                  />
                </label>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <span className="text-xs text-gray-400">
                    {doc?.updatedAt
                      ? `Last saved ${new Date(doc.updatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`
                      : 'Using default template (not edited yet)'}
                  </span>
                  <div className="flex items-center gap-2">
                    {dirty && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => {
                          if (!doc) return
                          setTitle(doc.title)
                          setContent(doc.content)
                        }}
                        className="rounded-full px-4 py-2 text-sm text-gray-600 hover:bg-gray-100"
                      >
                        Reset
                      </button>
                    )}
                    <button
                      type="submit"
                      disabled={saving || !dirty}
                      className="inline-flex items-center gap-1.5 rounded-full bg-brand-800 px-5 py-2 text-sm font-medium text-white shadow-sm hover:bg-brand-900 disabled:opacity-50"
                    >
                      <Check size={16} /> {saving ? 'Saving…' : 'Save'}
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>
        </div>
      </div>
    </AppLayout>
  )
}
