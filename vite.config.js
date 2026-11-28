import react from '@vitejs/plugin-react'
import { fileURLToPath, URL as NodeURL } from 'node:url'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      'react-router-dom': fileURLToPath(
        new NodeURL('./src/lib/router.jsx', import.meta.url),
      ),
    },
  },
  build: {
    // Some Windows preview/antivirus handles briefly block deletion of old
    // hashed assets. New builds are content-hashed, so keeping them is safe.
    emptyOutDir: false,
  },
})