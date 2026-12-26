import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  build: { target: ['safari15', 'chrome120'], cssTarget: 'safari15' },
  server: { proxy: {
    '/api': 'http://127.0.0.1:1234',
    '/collab': { target: 'ws://127.0.0.1:1234', ws: true },
  } },
})
