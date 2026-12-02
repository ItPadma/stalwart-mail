import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/jmap': { target: 'https://mail.company.test', changeOrigin: true, secure: false },
    },
  },
})