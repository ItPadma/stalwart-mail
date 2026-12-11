import { useNavigate, useSearchParams } from 'react-router'
import AppLayout from '../components/AppLayout'
import ComposeForm from '../components/ComposeForm'
import { AccountProvider, basePath } from '../hooks/useAccount'
import { useEmail, useRefreshMail } from '../hooks/useMail'
import { useMailApi } from '../hooks/useMailApi'
import { useNotice } from '../hooks/useNotice'
import { buildForward, buildFromDraft, buildReply, type ComposeInitial } from '../utils/compose'

// /compose                                   -> new email
// /compose?mode=reply|replyAll|forward&id=…  -> based on an existing email
// /compose?draft=…                           -> continue a saved draft
// &account=…                                 -> in a shared mailbox: sent as that mailbox (e.g. sales@)
export default function ComposePage() {
  const [params] = useSearchParams()
  const account = params.get('account')
  return (
    <AccountProvider key={account ?? 'me'} accountId={account}>
      <Compose />
    </AccountProvider>
  )
}

function Compose() {
  const [params] = useSearchParams()
  const account = params.get('account')
  const draft = params.get('draft') ?? undefined
  const mode = draft ? 'draft' : (params.get('mode') ?? 'new')
  const id = draft ?? params.get('id') ?? undefined
  const back = `${basePath(account)}/${params.get('back') ?? 'inbox'}`

  const { sender } = useMailApi() // reply-all leaves out the address you send from (you, or e.g. sales@)
  const { data: original, isLoading } = useEmail(mode === 'new' ? undefined : id)
  const refresh = useRefreshMail()
  const { notify, fail } = useNotice()
  const navigate = useNavigate()

  let initial: ComposeInitial | null = { mode: 'new' }
  if (mode !== 'new') {
    if (!original) initial = null
    else if (mode === 'draft') initial = buildFromDraft(original)
    else if (mode === 'forward') initial = buildForward(original)
    else initial = buildReply(original, sender.email, mode === 'replyAll')
  }

  return (
    <AppLayout>
      <article className="min-w-0 flex-1 overflow-y-auto p-4 md:p-6">
        {initial ? (
          <ComposeForm
            key={`${mode}-${id ?? 'new'}`}
            initial={initial}
            onCancel={(discarded) => {
              if (discarded) notify('Draft discarded')
              if (draft) navigate(back)
              else navigate(-1)
            }}
            onSaved={() => {
              notify('Draft saved')
              navigate(back)
            }}
            onSent={(waiting, refused) => {
              refresh()
              if (refused.length) fail(new Error(`Sent, but not to ${refused.map((r) => `${r.email} (${r.reason})`).join(', ')}.`))
              else notify(waiting ? 'Sent for admin approval: it is delivered once an admin releases it.' : 'Email sent ✓')
              navigate(back)
            }}
          />
        ) : (
          <p className="text-gray-500">{isLoading ? 'Loading…' : draft ? 'This draft was sent or deleted.' : 'Original email not found.'}</p>
        )}
      </article>
    </AppLayout>
  )
}
