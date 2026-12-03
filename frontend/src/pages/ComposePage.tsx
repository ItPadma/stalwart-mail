import { useNavigate, useSearchParams } from 'react-router'
import AppLayout from '../components/AppLayout'
import ComposeForm from '../components/ComposeForm'
import { useEmail, useRefreshMail } from '../hooks/useMail'
import { useMailApi } from '../hooks/useMailApi'
import { useNotice } from '../hooks/useNotice'
import { buildForward, buildFromDraft, buildReply, type ComposeInitial } from '../utils/compose'

// /compose                                   -> new email
// /compose?mode=reply|replyAll|forward&id=…  -> based on an existing email
// /compose?draft=…                           -> continue a saved draft
export default function ComposePage() {
  const [params] = useSearchParams()
  const draft = params.get('draft') ?? undefined
  const mode = draft ? 'draft' : (params.get('mode') ?? 'new')
  const id = draft ?? params.get('id') ?? undefined
  const back = `/mail/${params.get('back') ?? 'inbox'}`

  const { me } = useMailApi()
  const { data: original, isLoading } = useEmail(mode === 'new' ? undefined : id)
  const refresh = useRefreshMail()
  const { notify } = useNotice()
  const navigate = useNavigate()

  let initial: ComposeInitial | null = { mode: 'new' }
  if (mode !== 'new') {
    if (!original) initial = null
    else if (mode === 'draft') initial = buildFromDraft(original)
    else if (mode === 'forward') initial = buildForward(original)
    else initial = buildReply(original, me.email, mode === 'replyAll')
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
            onSent={() => {
              refresh()
              notify('Email sent ✓')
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
