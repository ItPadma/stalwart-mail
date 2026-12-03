import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { parseSearch } from '../utils/search'
import { useMailApi } from './useMailApi'

// Data the screens need. TanStack Query caches it, retries, and keeps only the answer
// for what is on screen now (clicking quickly between emails is safe).

export function useMailboxes() {
  const { api } = useMailApi()
  return useQuery({ queryKey: ['mailboxes'], queryFn: () => api!.getMailboxes(), enabled: !!api, refetchInterval: 60_000 })
}

// Folder list, loaded page by page (endless scrolling)
export function useEmails(mailboxId?: string) {
  const { api } = useMailApi()
  return useInfiniteQuery({
    queryKey: ['emails', mailboxId],
    queryFn: ({ pageParam }) => api!.getEmails(mailboxId!, pageParam),
    initialPageParam: 0,
    getNextPageParam: (last) => {
      const next = last.position + last.list.length
      return next < last.total ? next : undefined
    },
    enabled: !!api && !!mailboxId,
    refetchInterval: 60_000,
  })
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

// My mailbox storage (shown at the bottom of the sidebar)
export function useStorage() {
  const { api } = useMailApi()
  return useQuery({ queryKey: ['storage'], queryFn: () => api!.getStorage(), enabled: !!api, refetchInterval: 120_000 })
}

// After any change (move, delete, send...), reload folder counts and lists.
export function useRefreshMail() {
  const qc = useQueryClient()
  return () => {
    qc.invalidateQueries({ queryKey: ['mailboxes'] })
    qc.invalidateQueries({ queryKey: ['emails'] })
    qc.invalidateQueries({ queryKey: ['search'] })
    qc.invalidateQueries({ queryKey: ['storage'] })
  }
}

// Mark read/unread, used by the list and the opened email (same behaviour everywhere)
export function useMarkSeen() {
  const { api } = useMailApi()
  const qc = useQueryClient()
  const refresh = useRefreshMail()
  return async (id: string, seen: boolean) => {
    await api!.setSeen(id, seen)
    qc.setQueryData(['email', id], (old: { keywords?: Record<string, boolean> } | null | undefined) =>
      old ? { ...old, keywords: { ...old.keywords, $seen: seen } } : old,
    )
    refresh()
  }
}
