import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { runCli, importModule } from '../src/cli/run.js'
import { generateContent } from '../src/cli/generate.js'

// Schema files are written to a temp dir, so they import zod and envcase by absolute URL.
const ZOD_URL = pathToFileURL(createRequire(import.meta.url).resolve('zod')).href
const ENVCASE_URL = pathToFileURL(resolve(__dirname, '../src/index.ts')).href
const CLI_LOADING = Symbol.for('envcase.cli-loading')

const SCHEMA_SOURCE = `
import { z } from '${ZOD_URL}'
import { defineEnv } from '${ENVCASE_URL}'
export const schema = {
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().url(),
  NODE_ENV: z.enum(['development', 'production']),
}
// Would throw (DATABASE_URL is missing) if the CLI didn't silence it while loading.
export const env = defineEnv(schema, { source: {} })
export const loadingFlagDuringImport = globalThis[Symbol.for('envcase.cli-loading')]
`

const EXPECTED_EXAMPLE = generateContent({
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().url(),
  NODE_ENV: z.enum(['development', 'production']),
})

let dir: string
let stdout: ReturnType<typeof vi.spyOn>
let stderr: ReturnType<typeof vi.spyOn>
const originalCwd = process.cwd()

function out(): string {
  return stdout.mock.calls.map((c) => c.join(' ')).join('\n')
}
function err(): string {
  return stderr.mock.calls.map((c) => c.map(String).join(' ')).join('\n')
}
function write(name: string, content: string): string {
  const path = join(dir, name)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content)
  return path
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'envcase-cli-'))
  stdout = vi.spyOn(console, 'log').mockImplementation(() => {})
  stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  process.chdir(originalCwd)
  vi.restoreAllMocks()
  vi.doUnmock('jiti')
  rmSync(dir, { recursive: true, force: true })
})

// ── help / unknown ────────────────────────────────────────────────────────

describe('runCli — usage', () => {
  it.each([[[]], [['help']], [['--help']], [['-h']]])(
    'prints usage for %j and exits 0',
    async (argv) => {
      expect(await runCli(argv)).toBe(0)
      expect(out()).toContain('Usage:')
      expect(out()).toContain('envcase generate')
      expect(stderr).not.toHaveBeenCalled()
    }
  )

  it('rejects an unknown command with exit code 1', async () => {
    expect(await runCli(['frobnicate'])).toBe(1)
    expect(err()).toContain('[envcase] Unknown command: frobnicate')
    expect(err()).toContain('Usage:')
  })
})

// ── generate ──────────────────────────────────────────────────────────────

describe('runCli — generate', () => {
  it('writes .env.example from --schema to --output', async () => {
    const schemaPath = write('env.mjs', SCHEMA_SOURCE)
    const outputPath = join(dir, 'out.example')
    expect(await runCli(['generate', '--schema', schemaPath, '--output', outputPath])).toBe(0)
    expect(readFileSync(outputPath, 'utf8')).toBe(EXPECTED_EXAMPLE)
    expect(out()).toContain(`Generated ${outputPath}`)
  })

  it('accepts --flag=value', async () => {
    write('env.mjs', SCHEMA_SOURCE)
    process.chdir(dir)
    expect(await runCli(['generate', '--schema=env.mjs', '--output=out.example'])).toBe(0)
    expect(readFileSync(join(dir, 'out.example'), 'utf8')).toBe(EXPECTED_EXAMPLE)
  })

  it('defaults to src/env.ts and .env.example in the current directory', async () => {
    write('src/env.ts', SCHEMA_SOURCE)
    process.chdir(dir)
    expect(await runCli(['generate'])).toBe(0)
    expect(readFileSync(join(dir, '.env.example'), 'utf8')).toBe(EXPECTED_EXAMPLE)
  })

  it('silences defineEnv while importing the schema, then clears the flag', async () => {
    const schemaPath = write('env.mjs', SCHEMA_SOURCE)
    expect(await runCli(['generate', '--schema', schemaPath, '--output', join(dir, 'x')])).toBe(0)
    const mod = (await import(pathToFileURL(schemaPath).href)) as Record<string, unknown>
    expect(mod['loadingFlagDuringImport']).toBe(true)
    expect((globalThis as Record<symbol, unknown>)[CLI_LOADING]).toBeUndefined()
  })

  it('reports unexpected errors (e.g. an unwritable output path) with exit code 1', async () => {
    const schemaPath = write('env.mjs', SCHEMA_SOURCE)
    const outputPath = join(dir, 'no-such-dir', '.env.example')
    expect(await runCli(['generate', '--schema', schemaPath, '--output', outputPath])).toBe(1)
    expect(err()).toContain('[envcase] Unexpected error:')
    expect(err()).toContain('ENOENT')
    expect(existsSync(outputPath)).toBe(false)
  })
})

// ── schema loading failures ──────────────────────────────────────────────

describe('runCli — schema loading errors', () => {
  it('fails when the schema file does not exist', async () => {
    process.chdir(dir)
    expect(await runCli(['check'])).toBe(1)
    expect(err()).toContain('[envcase] Schema file not found: src/env.ts')
    expect(err()).toContain('💡')
  })

  it('fails with the import error when the schema file throws', async () => {
    const schemaPath = write('broken.mjs', `throw new Error('kaboom')\n`)
    expect(await runCli(['check', '--schema', schemaPath])).toBe(1)
    expect(err()).toContain(`[envcase] Failed to import schema file ${schemaPath}:`)
    expect(err()).toContain('kaboom')
    expect((globalThis as Record<symbol, unknown>)[CLI_LOADING]).toBeUndefined()
  })

  it('stringifies non-Error values thrown by the schema file', async () => {
    const schemaPath = write('throws-string.mjs', `throw 'plain string'\n`)
    expect(await runCli(['check', '--schema', schemaPath])).toBe(1)
    expect(err()).toContain('  plain string')
  })

  it.each([
    ['has no schema export', 'export const env = {}\n'],
    ['exports a non-object schema', 'export const schema = 42\n'],
  ])('fails when the file %s', async (_label, source) => {
    const schemaPath = write('no-schema.mjs', source)
    expect(await runCli(['generate', '--schema', schemaPath])).toBe(1)
    expect(err()).toContain('No "schema" export found')
    expect(err()).toContain('export const schema = {')
  })
})

// ── check ─────────────────────────────────────────────────────────────────

describe('runCli — check', () => {
  it('exits 0 and reports success for a valid .env', async () => {
    const schemaPath = write('env.mjs', SCHEMA_SOURCE)
    const envPath = write('.env', 'DATABASE_URL=https://db.example.com\nNODE_ENV=production\n')
    expect(await runCli(['check', '--schema', schemaPath, '--env', envPath])).toBe(0)
    expect(out()).toBe('[envcase] ✅ All environment variables are valid.')
  })

  it('exits 1 and lists the problems for an invalid .env (default path)', async () => {
    write('env.mjs', SCHEMA_SOURCE)
    write('.env', 'NODE_ENV=prod\nPORT=abc\n')
    process.chdir(dir)
    expect(await runCli(['check', '--schema', 'env.mjs'])).toBe(1)
    expect(out()).toBe(
      '[envcase] ❌ Validation failed:\n' +
        '  PORT → Expected number, got "abc"\n' +
        '  DATABASE_URL → Required but missing\n' +
        '  NODE_ENV → Expected "development" | "production", got "prod"' +
        '\n\n  💡 Fix the values above in your .env file, then run `npx envcase check` again.'
    )
  })
})

// ── prefixed schemas (Vite / Next.js style) ──────────────────────────────

// Uses adapter: 'deno', which throws outside Deno, standing in for adapter: 'vite'
// under plain Node (vitest itself provides import.meta.env, so vite would not throw here).
const PREFIXED_SCHEMA_SOURCE = `
import { z } from '${ZOD_URL}'
import { defineEnv } from '${ENVCASE_URL}'
export const schema = {
  API_URL: z.string().url(),
  ENABLE_ANALYTICS: z.coerce.boolean().default(false),
}
export const env = defineEnv(schema, { adapter: 'deno', prefix: 'VITE_' })
`

describe('runCli — prefixed schema with a runtime-only adapter', () => {
  it('generate --prefix loads the schema and writes prefixed keys', async () => {
    const schemaPath = write('env.mjs', PREFIXED_SCHEMA_SOURCE)
    const outputPath = join(dir, 'out.example')
    expect(
      await runCli([
        'generate',
        '--schema',
        schemaPath,
        '--output',
        outputPath,
        '--prefix',
        'VITE_',
      ])
    ).toBe(0)
    expect(readFileSync(outputPath, 'utf8')).toBe(
      'VITE_API_URL=  # string (url) — required\n' +
        'VITE_ENABLE_ANALYTICS=false  # boolean — default: false\n'
    )
  })

  it('check --prefix validates prefixed variables', async () => {
    const schemaPath = write('env.mjs', PREFIXED_SCHEMA_SOURCE)
    const envPath = write('.env', 'VITE_API_URL=http://localhost:3000\n')
    expect(
      await runCli(['check', '--schema', schemaPath, '--env', envPath, '--prefix=VITE_'])
    ).toBe(0)
    expect(out()).toBe('[envcase] ✅ All environment variables are valid.')
  })

  it('check --prefix reports problems under the prefixed names', async () => {
    const schemaPath = write('env.mjs', PREFIXED_SCHEMA_SOURCE)
    const envPath = write('.env', 'API_URL=http://localhost:3000\nVITE_ENABLE_ANALYTICS=maybe\n')
    expect(
      await runCli(['check', '--schema', schemaPath, '--env', envPath, '--prefix', 'VITE_'])
    ).toBe(1)
    expect(out()).toBe(
      '[envcase] ❌ Validation failed:\n' +
        '  VITE_API_URL → Required but missing\n' +
        '  VITE_ENABLE_ANALYTICS → Expected boolean (true/false, 1/0, yes/no, on/off), got "maybe"' +
        '\n\n  💡 Fix the values above in your .env file, then run `npx envcase check` again.'
    )
  })
})

// ── diff ──────────────────────────────────────────────────────────────────

describe('runCli — diff', () => {
  it('exits 1 when a required variable is missing', async () => {
    const examplePath = write('ex', EXPECTED_EXAMPLE)
    const envPath = write('.env', 'PORT=1\n')
    expect(await runCli(['diff', '--example', examplePath, '--env', envPath])).toBe(1)
    expect(out()).toContain('missing 2 variables')
    expect(out()).toContain('+ DATABASE_URL  (required)')
  })

  it('exits 0 when only optional or defaulted variables are missing (default paths)', async () => {
    write('.env.example', 'PORT=3000  # number — default: 3000\nDSN=  # string — optional\n')
    write('.env', '')
    process.chdir(dir)
    expect(await runCli(['diff'])).toBe(0)
    expect(out()).toContain('+ PORT  (has default: 3000)')
    expect(out()).toContain('+ DSN  (optional)')
  })
})

// ── argument validation ───────────────────────────────────────────────────

describe('runCli — argument validation', () => {
  it.each([
    [
      ['check', '--schem', 'env.mjs'],
      'Unknown option --schem for "check"',
      '--schema, --env, --prefix',
    ],
    [['diff', '--schema=x'], 'Unknown option --schema for "diff"', '--example, --env'],
    [
      ['generate', 'stray'],
      'Unexpected argument "stray" for "generate"',
      '--schema, --output, --prefix',
    ],
    [['generate', '--output'], 'Missing value for --output', '--output <value>'],
    [['check', '--env', '--prefix', 'VITE_'], 'Missing value for --env', '--env <value>'],
  ])('rejects %j with exit code 1', async (argv, message, hint) => {
    process.chdir(dir)
    expect(await runCli(argv)).toBe(1)
    expect(err()).toContain(`[envcase] ${message}`)
    expect(err()).toContain('💡')
    expect(err()).toContain(hint)
    expect(out()).toBe('')
  })
})

// ── missing input files ───────────────────────────────────────────────────

describe('runCli — missing input files', () => {
  it('check fails when an explicit --env file does not exist', async () => {
    const schemaPath = write('env.mjs', SCHEMA_SOURCE)
    expect(await runCli(['check', '--schema', schemaPath, '--env', join(dir, '.env.typo')])).toBe(1)
    expect(err()).toContain('[envcase] Env file not found:')
    expect(err()).toContain('💡 Check the path passed to --env.')
    expect(out()).toBe('')
  })

  it('check warns, then validates defaults only, when the default .env is missing', async () => {
    write('env.mjs', SCHEMA_SOURCE)
    process.chdir(dir)
    expect(await runCli(['check', '--schema', 'env.mjs'])).toBe(1)
    expect(err()).toContain('[envcase] ⚠️  No .env file found')
    expect(err()).toContain('💡 Pass --env <path>')
    expect(out()).toContain('DATABASE_URL → Required but missing')
  })

  it('diff fails instead of reporting "nothing missing" when .env.example does not exist', async () => {
    write('.env', 'A=1\n')
    process.chdir(dir)
    expect(await runCli(['diff'])).toBe(1)
    expect(err()).toContain('[envcase] .env.example not found')
    expect(err()).toContain('npx envcase generate')
    expect(out()).not.toContain('nothing missing')
  })
})

// ── importModule: TypeScript fallback for older Node versions ────────────

describe('importModule', () => {
  const unknownExtension = async (): Promise<never> => {
    throw Object.assign(new Error('Unknown file extension ".ts"'), {
      code: 'ERR_UNKNOWN_FILE_EXTENSION',
    })
  }

  it('uses the native import when it works', async () => {
    const path = write('plain.mjs', 'export const value = 7\n')
    expect(await importModule(path)).toMatchObject({ value: 7 })
  })

  it('rethrows import errors other than an unknown file extension', async () => {
    const boom = Object.assign(new Error('syntax'), { code: 'ERR_SOMETHING_ELSE' })
    await expect(
      importModule('/x/env.ts', async () => {
        throw boom
      })
    ).rejects.toBe(boom)
  })

  it('falls back to jiti when Node cannot load .ts files', async () => {
    const jitiImport = vi.fn(async () => ({ schema: { A: 'from-jiti' } }))
    const createJiti = vi.fn(() => ({ import: jitiImport }))
    vi.doMock('jiti', () => ({ createJiti }))
    expect(await importModule('/x/env.ts', unknownExtension)).toEqual({
      schema: { A: 'from-jiti' },
    })
    expect(jitiImport).toHaveBeenCalledWith('/x/env.ts')
    expect(createJiti.mock.calls[0][0]).toMatch(/^file:/)
  })

  it('explains how to fix it when jiti is not installed', async () => {
    vi.doMock('jiti', () => {
      throw new Error('Cannot find package "jiti"')
    })
    await expect(importModule('/x/env.ts', unknownExtension)).rejects.toMatchObject({
      message: expect.stringContaining('[envcase] Cannot load TypeScript file /x/env.ts'),
    })
  })

  it('runCli prints the jiti hint as-is, not wrapped as an import failure', async () => {
    vi.doMock('jiti', () => {
      throw new Error('Cannot find package "jiti"')
    })
    const schemaPath = write('env.ts', SCHEMA_SOURCE)
    const envPath = write('.env', '')
    expect(
      await runCli(['check', '--schema', schemaPath, '--env', envPath], unknownExtension)
    ).toBe(1)
    expect(stderr).toHaveBeenCalledTimes(1)
    expect(err()).toMatch(/^\[envcase\] Cannot load TypeScript file .*env\.ts on Node /)
    expect(err()).toContain('Node 22.18+')
    expect(err()).not.toContain('Failed to import schema file')
    expect((globalThis as Record<symbol, unknown>)[CLI_LOADING]).toBeUndefined()
  })

  it('runCli loads the schema through jiti on older Node versions', async () => {
    vi.doMock('jiti', () => ({
      createJiti: (): { import: () => Promise<unknown> } => ({
        import: async (): Promise<unknown> => ({ schema: { A: z.string() } }),
      }),
    }))
    const schemaPath = write('env.ts', SCHEMA_SOURCE)
    const envPath = write('.env', 'A=hello\n')
    expect(
      await runCli(['check', '--schema', schemaPath, '--env', envPath], unknownExtension)
    ).toBe(0)
    expect(out()).toContain('All environment variables are valid')
  })
})
