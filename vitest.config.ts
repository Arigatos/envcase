import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Don't pick up PostCSS configs from parent directories
  css: { postcss: {} },
  test: {
    globals: true,
    include: ['packages/*/tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      // skipFull: false lists every file, including those at 100%
      reporter: [['text', { skipFull: false }], 'lcov'],
      include: ['packages/*/src/**'],
      exclude: [
        // Process entry point: only wires runCli() to process.argv/process.exit.
        // It runs in a child process in tests/cli-bin.test.ts (against the
        // built CLI), which v8 coverage of the test process can't see.
        'packages/envcase/src/cli/index.ts',
      ],
      // Core is fully covered; fail `test:coverage` (and CI) on any regression.
      thresholds: {
        lines: 100,
        branches: 100,
        functions: 100,
        statements: 100,
      },
    },
  },
})
