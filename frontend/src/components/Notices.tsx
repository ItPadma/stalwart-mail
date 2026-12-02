import { AlertCircle, CheckCircle2, X } from 'lucide-react'
import { useMailApi } from '../hooks/useMailApi'
import { useNotice } from '../hooks/useNotice'

// Green "done" bar and red error bar under the header
export default function Notices() {
  const { notice, error, clear } = useNotice()
  const { sessionError } = useMailApi()
  const shownError = error || (sessionError ? String(sessionError) : '')

  return (
    <>
      {notice && (
        <div className="flex items-center gap-2 border-b border-green-200 bg-green-50 px-4 py-2 text-green-800">
          <CheckCircle2 size={16} className="shrink-0" />
          <span className="flex-1">{notice}</span>
          <button onClick={clear} aria-label="Close">
            <X size={16} />
          </button>
        </div>
      )}
      {shownError && (
        <div className="flex items-center gap-2 border-b border-red-200 bg-red-50 px-4 py-2 text-red-800">
          <AlertCircle size={16} className="shrink-0" />
          <span className="min-w-0 flex-1 break-words">{shownError}</span>
          <button onClick={clear} aria-label="Close">
            <X size={16} />
          </button>
        </div>
      )}
    </>
  )
}
