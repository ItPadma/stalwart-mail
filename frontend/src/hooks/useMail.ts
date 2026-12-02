import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { parseSearch } from '../utils/search'
import { useMailApi } from './useMailApi'

// Data the screens need. TanStack Query caches it, retries, and keeps only the answer
// for what is on screen now (clicking quickly between emails is safe).

export function useMailboxes() {
  const { api } = useMailApi()
  return useQuery({ queryKey: ['mailboxes'], queryFn: () => api!.getMailboxes(), enabled: !!api, refetchInterval: 60_000 })
}

export function useEmails(mailboxId?: string) {
  const { api } = useMailApi()
  return useQuery({ queryKey: ['emails', mailboxId], queryFn: () => api!.getEmails(mailboxId!), enabled: !!api && !!mailboxId, refetchInterval: 60_000 })
}

export function useEmail(id?: string) {
  const { api } = useMailApi()
  return useQuery({ queryKey: ['email', id], queryFn: () => api!.getEmail(id!), enabled: !!api && !!id, staleTime: 60_000 })
}

export function useSearch(q: string) {
  const { api } = useMailApi()
  const filter = useMemo(() => parseSearch(q), [q])
  return useQuery({ queryKey: ['search', q], queryFn: () => api!.search(filter!), enabled: !!api && !!filter })
}

// After any change (move, delete, send...), reload folder counts and lists.
export function useRefreshMail() {
  const qc = useQueryClient()
  return () => {
    qc.invalidateQueries({ queryKey: ['mailboxes'] })
    qc.invalidateQueries({ queryKey: ['emails'] })
    qc.invalidateQueries({ queryKey: ['search'] })
  }
}
