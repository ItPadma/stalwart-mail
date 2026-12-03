import { useQuery } from '@tanstack/react-query'
import { useMemo, useRef } from 'react'
import { useAuth } from 'react-oidc-context'
import { getSession, mailAccountId, sharedAccounts } from '../api/jmap'
import { createMailApi } from '../api/mail'
import { sharedLabel, useAccountId } from './useAccount'

// Gives screens the mail API, always using the newest login token.
// account: undefined = the mailbox of the current screen (own or shared), null = always the person's own.
export function useMailApi(account?: string | null) {
  const auth = useAuth()
  const token = useRef('')
  token.current = auth.user?.access_token ?? ''
  const current = useAccountId()
  const wanted = account === undefined ? current : account

  // Re-read every 5 minutes: shared accounts appear or disappear when an admin changes membership
  const session = useQuery({ queryKey: ['session'], queryFn: () => getSession(token.current), staleTime: 300_000, refetchInterval: 300_000 })
  const accountId = session.data ? (wanted ?? mailAccountId(session.data)) : null
  const api = useMemo(
    () => (session.data && accountId ? createMailApi(() => token.current, session.data, accountId) : null),
    [session.data, accountId],
  )
  const shared = useMemo(() => (session.data ? sharedAccounts(session.data) : []), [session.data])

  const email = String(auth.user?.profile.email ?? session.data?.username ?? '')
  const name = String(auth.user?.profile.name ?? email)
  // Who emails are sent as: the person, or the shared mailbox (e.g. "Sales <sales@…>")
  const sharedAccount = wanted ? shared.find((a) => a.id === wanted) : undefined
  const sender = sharedAccount ? { email: sharedAccount.name, name: sharedLabel(sharedAccount.name) } : { email, name }

  return {
    api,
    accountKey: wanted ?? 'me', // part of the cache keys, so mailboxes of different accounts never mix
    sessionError: session.error,
    me: { email, name },
    sender,
    sharedAccounts: shared,
    logout: () => auth.signoutRedirect(),
  }
}
