import { useEffect, useState } from 'react'
import { useAuth } from 'react-oidc-context'

export default function App() {
  const auth = useAuth()
  const [session, setSession] = useState<any>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!auth.user) return
    fetch('/jmap/session', { headers: { Authorization: `Bearer ${auth.user.access_token}` } })
      .then(r => (r.ok ? r.json() : Promise.reject(`${r.status} ${r.statusText}`)))
      .then(setSession)
      .catch(e => setError(String(e)))
  }, [auth.user])

  if (auth.isLoading) return <p>Loading…</p>
  if (auth.error) return <p>Login error: {auth.error.message}</p>
  if (!auth.isAuthenticated) return <button onClick={() => auth.signinRedirect()}>Log in</button>

  return (
    <div>
      <p>Logged in as {auth.user?.profile.email}</p>
      {error && <p>JMAP error: {error}</p>}
      {session && <p>JMAP OK: {session.username}, accounts: {Object.keys(session.accounts).length}</p>}
      <button onClick={() => auth.signoutRedirect()}>Log out</button>
    </div>
  )
}