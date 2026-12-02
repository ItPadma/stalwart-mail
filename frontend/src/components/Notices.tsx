import { AlertCircle, CheckCircle2, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useMailApi } from '../hooks/useMailApi'
import { useNotice } from '../hooks/useNotice'

// One floating message that slides in and fades out (also when it closes by itself)
function Toast({ text, kind, onClose }: { text: string; kind: 'ok' | 'error'; onClose: () => void }) {
  const [shown, setShown] = useState('') // keeps the text during the fade-out
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (text) {
      setShown(text)
      const id = requestAnimationFrame(() => setVisible(true))
      return () => cancelAnimationFrame(id)
    }
    setVisible(false)
  }, [text])

  if (!shown) return null
  const style = kind === 'ok' ? 'bg-gray-900 text-white' : 'bg-red-600 text-white'
  const Icon = kind === 'ok' ? CheckCircle2 : AlertCircle

  return (
    <div
      role={kind === 'error' ? 'alert' : 'status'}
      onTransitionEnd={() => !visible && setShown('')}
      className={`pointer-events-auto flex max-w-[92vw] items-center gap-3 rounded-2xl px-4 py-3 shadow-xl transition-all duration-300 ease-out md:max-w-md ${style} ${
        visible ? 'translate-y-0 opacity-100' : 'translate-y-4 opacity-0'
      }`}
    >
      <Icon size={18} className="shrink-0" />
      <span className="min-w-0 flex-1 break-words">{shown}</span>
      <button onClick={onClose} aria-label="Close" className="rounded-full p-1 hover:bg-white/15">
        <X size={16} />
      </button>
    </div>
  )
}

// Green "done" (closes after 4 s) and red errors (stay until closed), bottom of the screen
export default function Notices() {
  const { notice, error, clear } = useNotice()
  const { sessionError } = useMailApi()
  const shownError = error || (sessionError ? String(sessionError) : '')

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex flex-col items-center gap-2 px-3 md:items-start md:px-6">
      <Toast text={shownError} kind="error" onClose={clear} />
      <Toast text={notice} kind="ok" onClose={clear} />
    </div>
  )
}
