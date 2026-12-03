import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import Dialog from '../components/Dialog'

// One confirmation dialog for the whole app:  if (await confirm({...})) { ... }
type Options = { title: string; message: ReactNode; confirmText: string; danger?: boolean }
type ConfirmFn = (o: Options) => Promise<boolean>

const ConfirmContext = createContext<ConfirmFn | null>(null)

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<Options | null>(null)
  const [open, setOpen] = useState(false)
  const resolver = useRef<(ok: boolean) => void>(() => {})

  const confirm = useCallback<ConfirmFn>((o) => {
    setOptions(o)
    setOpen(true)
    return new Promise<boolean>((resolve) => (resolver.current = resolve))
  }, [])

  const finish = (ok: boolean) => {
    setOpen(false)
    resolver.current(ok)
  }

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <Dialog open={open} title={options?.title ?? ''} onClose={() => finish(false)}>
        {options && (
          <div className="space-y-4">
            <div className="text-gray-700">{options.message}</div>
            <div className="flex justify-end gap-2">
              <button className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={() => finish(false)}>
                Cancel
              </button>
              <button
                autoFocus
                className={`rounded-full px-5 py-2.5 font-medium text-white ${options.danger ? 'bg-red-600 hover:bg-red-700' : 'bg-brand-800 hover:bg-brand-900'}`}
                onClick={() => finish(true)}
              >
                {options.confirmText}
              </button>
            </div>
          </div>
        )}
      </Dialog>
    </ConfirmContext.Provider>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext)
  if (!ctx) throw new Error('useConfirm must be used inside ConfirmProvider')
  return ctx
}
