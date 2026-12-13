import { defineConfig } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'

export default defineConfig({
  plugins: [svelte()],
  // Keep PostCSS config resolution inside this project: an empty inline config
  // stops Vite from searching parent directories for a postcss.config file.
  css: { postcss: {} },
})
