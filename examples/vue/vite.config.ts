import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  // Keep PostCSS config resolution inside this project: an empty inline config
  // stops Vite from searching parent directories for a postcss.config file.
  css: { postcss: {} },
})
