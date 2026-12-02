import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/jmap': { target: 'https://mail.company.test', changeOrigin: true, secure: false },
      '/admin-api': { target: 'https://mail.company.test', changeOrigin: true, secure: false },
    },
  },
})
