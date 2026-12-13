import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Don't pick up PostCSS configs from parent directories
  css: { postcss: {} },
  test: {
    globals: true,
    include: ['packages/*/tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['packages/*/src/**'],
    },
  },
})
