import { defineConfig } from 'tsup'

// tsup 8's DTS step always passes `baseUrl` to the TypeScript compiler, which
// TypeScript 6 reports as deprecated (TS5101). Silence that for the DTS build only.
const dts = { compilerOptions: { ignoreDeprecations: '6.0' } }

export default defineConfig([
  // Core library — both ESM and CJS
  {
    entry: {
      index: 'src/index.ts',
    },
    format: ['esm', 'cjs'],
    dts,
    clean: true,
    sourcemap: true,
    outDir: 'dist',
    esbuildOptions(options, context) {
      if (context.format === 'cjs') {
        options.define = { ...options.define, 'import.meta.env': 'undefined' }
      }
    },
  },
  // Adapters — ESM + CJS (in CJS, import.meta.env is replaced with undefined)
  {
    entry: {
      'adapters/index': 'src/adapters/index.ts',
    },
    format: ['esm', 'cjs'],
    dts,
    sourcemap: true,
    outDir: 'dist',
    esbuildOptions(options, context) {
      if (context.format === 'cjs') {
        options.define = { ...options.define, 'import.meta.env': 'undefined' }
      }
    },
  },
  // CLI — ESM only, executable
  {
    entry: {
      'cli/index': 'src/cli/index.ts',
    },
    format: ['esm'],
    dts: false,
    sourcemap: true,
    outDir: 'dist',
    banner: {
      js: '#!/usr/bin/env node',
    },
  },
])
