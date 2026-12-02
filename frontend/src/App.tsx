import { useAuth } from 'react-oidc-context'
import Inbox from './Inbox'

export default function App() {
  const auth = useAuth()

  if (auth.isLoading) return <p className="p-6">Loading…</p>
  if (auth.error) return <p className="p-6 text-red-600">Login error: {auth.error.message}</p>
  if (!auth.isAuthenticated) {
    return (
      <div className="grid h-screen place-items-center">
        <button className="rounded bg-blue-600 px-4 py-2 text-white" onClick={() => auth.signinRedirect()}>
          Log in
        </button>
      </div>
    )
  }
  return <Inbox />
}
