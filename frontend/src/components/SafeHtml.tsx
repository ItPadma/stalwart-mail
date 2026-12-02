import { useEffect, useRef } from 'react'

// Shows already-cleaned HTML inside a shadow root, so the email's CSS can't change our app.
export default function SafeHtml({ html }: { html: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const host = ref.current
    if (!host) return
    const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
    root.innerHTML =
      '<style>:host{all:initial;display:block;font-family:system-ui,sans-serif;font-size:14px;line-height:1.5;color:#111;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}</style>' +
      html
  }, [html])
  // contain: keeps "position: fixed" tricks inside the email box
  return <div ref={ref} style={{ contain: 'content', overflow: 'auto' }} />
}
