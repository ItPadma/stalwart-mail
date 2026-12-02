import { useQuery } from '@tanstack/react-query'
import { useMemo, useRef } from 'react'
import { useAuth } from 'react-oidc-context'
import { getSession } from '../api/jmap'
import { createMailApi } from '../api/mail'

// Gives screens the mail API, always using the newest login token.
export function useMailApi() {
  const auth = useAuth()
  const token = useRef('')
  token.current = auth.user?.access_token ?? ''

  const session = useQuery({ queryKey: ['session'], queryFn: () => getSession(token.current), staleTime: Infinity })
  const api = useMemo(() => (session.data ? createMailApi(() => token.current, session.data) : null), [session.data])

  const email = String(auth.user?.profile.email ?? session.data?.username ?? '')
  const name = String(auth.user?.profile.name ?? email)
  return { api, sessionError: session.error, me: { email, name }, logout: () => auth.signoutRedirect() }
}
