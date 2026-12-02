import { useNavigate, useSearchParams } from 'react-router'
import AppLayout from '../components/AppLayout'
import ComposeForm from '../components/ComposeForm'
import { useEmail, useRefreshMail } from '../hooks/useMail'
import { useMailApi } from '../hooks/useMailApi'
import { useNotice } from '../hooks/useNotice'
import { buildForward, buildReply, type ComposeInitial } from '../utils/compose'

// /compose                                   -> new email
// /compose?mode=reply|replyAll|forward&id=…  -> based on an existing email
export default function ComposePage() {
  const [params] = useSearchParams()
  const mode = params.get('mode') ?? 'new'
  const id = params.get('id') ?? undefined
  const back = `/mail/${params.get('back') ?? 'inbox'}`

  const { me } = useMailApi()
  const { data: original, isLoading } = useEmail(mode === 'new' ? undefined : id)
  const refresh = useRefreshMail()
  const { notify } = useNotice()
  const navigate = useNavigate()

  let initial: ComposeInitial | null = { mode: 'new' }
  if (mode !== 'new') {
    if (!original) initial = null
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
            onCancel={() => navigate(-1)}
            onSent={() => {
              refresh()
              notify('Email sent ✓')
              navigate(back)
            }}
          />
        ) : (
          <p className="text-gray-500">{isLoading ? 'Loading…' : 'Original email not found.'}</p>
        )}
      </article>
    </AppLayout>
  )
}
