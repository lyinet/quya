import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const { QUYA_BIND_ADDR, QUYA_API_TARGET } = loadEnv(mode, root, 'QUYA_')
  const target = QUYA_API_TARGET || `http://${QUYA_BIND_ADDR || '127.0.0.1:3000'}`
  const proxy = { '/api': { target } }

  return {
    plugins: [react(), tailwindcss()],
    server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy },
    preview: { host: '127.0.0.1', port: 4173, strictPort: true, proxy },
  }
})
