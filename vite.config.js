import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    // Some Windows preview/antivirus handles briefly block deletion of old
    // hashed assets. New builds are content-hashed, so keeping them is safe.
    emptyOutDir: false,
  },
})
