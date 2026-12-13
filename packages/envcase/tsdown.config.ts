import { defineConfig, type UserConfig } from 'tsdown'

// Shared by every build:
// - fixedExtension: false keeps .js (ESM, "type": "module") and .cjs instead of
//   tsdown's .mjs default, matching the paths in package.json.
// - target es2020: the library also runs in browsers through Vite, so don't
//   emit syntax newer than the Node-based default would allow.
const shared: UserConfig = {
  outDir: 'dist',
  fixedExtension: false,
  target: 'es2020',
  sourcemap: true,
  report: false,
}

// The library entry points, as ESM + CJS with type declarations. CJS has no
// import.meta: replace it with `{}` there, so the Vite adapter's
// `import.meta.env` is undefined and auto-detection falls through to process.env.
const library = (entry: Record<string, string>, clean: boolean): UserConfig => ({
  ...shared,
  entry,
  format: {
    esm: {},
    cjs: { define: { 'import.meta': '{}' } },
  },
  // No declaration maps: they point into src/, which isn't published
  dts: { sourcemap: false },
  clean,
})

export default defineConfig([
  { ...library({ index: 'src/index.ts' }, true) },
  { ...library({ 'adapters/index': 'src/adapters/index.ts' }, false) },
  // CLI: ESM only, executable, no declarations
  {
    ...shared,
    entry: { 'cli/index': 'src/cli/index.ts' },
    format: ['esm'],
    dts: false,
    clean: false,
    banner: { js: '#!/usr/bin/env node' },
  },
])
