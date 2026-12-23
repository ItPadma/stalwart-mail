import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

function readBrandName(): string {
  try {
    const src = readFileSync(resolve(import.meta.dirname, 'src/config.ts'), 'utf8')
    const match = src.match(/export\s+const\s+BRAND\s*=\s*\{[\s\S]*?name:\s*['"]([^'"]+)['"]/)
    if (match?.[1]) return match[1]
  } catch {
    /* ignore */
  }
  return 'Office Mail'
}

function injectBrandHtml(): Plugin {
  return {
    name: 'inject-brand-html',
    transformIndexHtml(html) {
      return html.replace(/%BRAND_NAME%/g, readBrandName())
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), injectBrandHtml()],
  server: {
    port: 5173,
    proxy: {
      '/jmap': { target: 'https://mail.company.test', changeOrigin: true, secure: false },
      '/admin-api': { target: 'https://mail.company.test', changeOrigin: true, secure: false },
    },
  },
})
