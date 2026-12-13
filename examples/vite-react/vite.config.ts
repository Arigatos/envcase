import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // Keep PostCSS config resolution inside this project: an empty inline config
  // stops Vite from searching parent directories for a postcss.config file.
  css: { postcss: {} },
})
