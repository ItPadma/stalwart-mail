import DOMPurify from 'dompurify'

// Cleans email HTML. Remote images (tracking pixels) are removed unless allowRemote is true.
// cid: images (inline logos) are swapped for local blob URLs from cidMap.
export function sanitizeEmail(html: string, allowRemote: boolean, cidMap: Record<string, string>) {
  let blocked = 0
  const purify = DOMPurify(window) // fresh instance, so hooks don't pile up

  purify.addHook('uponSanitizeElement', (node, data) => {
    if (data.tagName === 'style' && !allowRemote && node.textContent && /url\(/i.test(node.textContent)) {
      node.textContent = node.textContent.replace(/url\([^)]*\)/gi, 'none')
      blocked++
    }
  })

  purify.addHook('afterSanitizeAttributes', (node) => {
    const el = node as Element
    if (!el.getAttribute) return
    if (el.tagName === 'A') {
      el.setAttribute('target', '_blank')
      el.setAttribute('rel', 'noopener noreferrer')
      const href = el.getAttribute('href')
      if (href) el.setAttribute('title', href) // hover shows the real link (phishing check)
    }
    for (const attr of ['src', 'background', 'poster']) {
      const v = el.getAttribute(attr)
      if (!v) continue
      if (v.toLowerCase().startsWith('cid:')) {
        const url = cidMap[v.slice(4).replace(/^<|>$/g, '')]
        if (url) el.setAttribute(attr, url)
        else el.removeAttribute(attr)
      } else if (/^https?:/i.test(v) && !allowRemote) {
        el.removeAttribute(attr)
        blocked++
      }
    }
    if (el.hasAttribute('srcset') && !allowRemote) {
      el.removeAttribute('srcset')
      blocked++
    }
    const style = el.getAttribute('style')
    if (style && !allowRemote && /url\(/i.test(style)) {
      el.setAttribute('style', style.replace(/url\([^)]*\)/gi, 'none'))
      blocked++
    }
  })

  const clean = purify.sanitize(html, {
    FORCE_BODY: true, // keep <style> blocks used by most emails
    FORBID_TAGS: ['form', 'input', 'button', 'textarea', 'select', 'iframe', 'object', 'embed', 'video', 'audio', 'link', 'meta', 'base'],
    FORBID_ATTR: ['action', 'formaction'],
    ALLOWED_URI_REGEXP: /^(?:https?|mailto|tel|cid):/i,
    ADD_ATTR: ['target'],
  }) as string

  return { html: clean, blocked }
}
