/**
 * Implementation of the `envcase` command. Dispatches to the generate, check
 * and diff subcommands. Kept apart from the process entry point (`index.ts`)
 * so it can be tested in-process: it never reads `process.argv` and never
 * calls `process.exit`; it returns the exit code instead.
 *
 * Usage:
 *   npx envcase generate [--schema <path>] [--output <path>] [--prefix <prefix>]
 *   npx envcase check [--schema <path>] [--env <path>] [--prefix <prefix>]
 *   npx envcase diff [--example <path>] [--env <path>]
 */

import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ZodTypeAny } from 'zod'
import { runGenerate } from './generate.js'
import { runCheck, formatCheckResult } from './check.js'
import { runDiff, formatDiffResult, hasRequiredMissing } from './diff.js'

/** Same symbol `defineEnv` checks: while set, it never throws or warns. */
const CLI_LOADING = Symbol.for('envcase.cli-loading')

/** Marks an expected failure whose message has already been written for the user. */
const CLI_FAILURE = Symbol('envcase.cli-failure')

interface CliFailure {
  [CLI_FAILURE]: true
  message: string
}

function isCliFailure(value: unknown): value is CliFailure {
  return typeof value === 'object' && value !== null && CLI_FAILURE in value
}

/**
 * Parses `--flag value` and `--flag=value` pairs, failing on anything else:
 * unknown options, options without a value and stray arguments. A typo like
 * `--schem` must not silently fall back to the default path.
 */
function parseArgs(
  command: string,
  argv: string[],
  allowed: readonly string[]
): Record<string, string> {
  const result: Record<string, string> = {}
  const validOptions = allowed.map((name) => `--${name}`).join(', ')
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) {
      fail(
        `[envcase] Unexpected argument "${arg}" for "${command}".\n` +
          `  💡 Options are passed as --name value. Valid options: ${validOptions}`
      )
    }
    const eqIdx = arg.indexOf('=')
    const name = eqIdx !== -1 ? arg.slice(2, eqIdx) : arg.slice(2)
    if (!allowed.includes(name)) {
      fail(
        `[envcase] Unknown option --${name} for "${command}".\n` +
          `  💡 Valid options: ${validOptions}`
      )
    }
    if (eqIdx !== -1) {
      result[name] = arg.slice(eqIdx + 1)
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      result[name] = argv[++i]
    } else {
      fail(`[envcase] Missing value for --${name}.\n  💡 Pass it as --${name} <value>.`)
    }
  }
  return result
}

/** Aborts the command: `runCli` prints `message` to stderr and returns exit code 1. */
function fail(message: string): never {
  const failure: CliFailure = { [CLI_FAILURE]: true, message }
  throw failure
}

/** Loads a module by URL. Normally Node's own `import()`; tests pass a fake to simulate older Node versions. */
type Importer = (url: string) => Promise<unknown>

const nativeImport: Importer = (url) => import(url)

/**
 * Import a module, falling back to `jiti` (if the user has it installed) for
 * TypeScript files on Node versions without built-in type stripping.
 *
 * @internal Exported for tests only.
 */
export async function importModule(
  absPath: string,
  importer: Importer = nativeImport
): Promise<Record<string, unknown>> {
  try {
    return (await importer(pathToFileURL(absPath).href)) as Record<string, unknown>
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'ERR_UNKNOWN_FILE_EXTENSION') throw err

    // Non-literal specifier: jiti is an optional dependency, not bundled.
    const jitiName = 'jiti'
    let jitiMod: { createJiti: (url: string) => { import: (p: string) => Promise<unknown> } }
    try {
      jitiMod = (await import(jitiName)) as typeof jitiMod
    } catch {
      fail(
        `[envcase] Cannot load TypeScript file ${absPath} on Node ${process.versions.node}.\n` +
          '  💡 Use Node 22.18+ (built-in TypeScript support), install `jiti` as a dev dependency\n' +
          '     (envcase uses it automatically), or point --schema at a .js/.mjs file.'
      )
    }
    return (await jitiMod.createJiti(import.meta.url).import(absPath)) as Record<string, unknown>
  }
}

async function loadSchema(
  schemaPath: string,
  importer: Importer
): Promise<Record<string, ZodTypeAny>> {
  const absPath = resolve(process.cwd(), schemaPath)
  if (!existsSync(absPath)) {
    fail(
      `[envcase] Schema file not found: ${schemaPath}\n` +
        '  💡 Pass the path with --schema, e.g. `npx envcase check --schema src/config/env.ts`'
    )
  }

  const g = globalThis as Record<symbol, unknown>
  let mod: Record<string, unknown>
  g[CLI_LOADING] = true
  try {
    mod = await importModule(absPath, importer)
  } catch (err) {
    if (isCliFailure(err)) throw err
    fail(
      `[envcase] Failed to import schema file ${schemaPath}:\n` +
        `  ${err instanceof Error ? err.message : String(err)}\n` +
        '  💡 Fix the error above, then run the command again.'
    )
  } finally {
    delete g[CLI_LOADING]
  }

  const schema = mod['schema'] as Record<string, ZodTypeAny> | undefined
  if (schema == null || typeof schema !== 'object') {
    fail(
      `[envcase] No "schema" export found in ${schemaPath}.\n` +
        '  💡 Export your raw Zod schema object next to your env:\n' +
        '     export const schema = { PORT: z.coerce.number(), ... }\n' +
        '     export const env = defineEnv(schema)'
    )
  }
  return schema
}

const USAGE = `Usage:
  envcase generate [--schema src/env.ts] [--output .env.example] [--prefix VITE_]
  envcase check    [--schema src/env.ts] [--env .env] [--prefix VITE_]
  envcase diff     [--example .env.example] [--env .env]

  --prefix  The prefix your defineEnv() call uses (e.g. VITE_, NEXT_PUBLIC_).`

async function dispatch(
  command: string | undefined,
  args: string[],
  importer: Importer
): Promise<number> {
  switch (command) {
    case 'generate': {
      const flags = parseArgs(command, args, ['schema', 'output', 'prefix'])
      const schemaPath = flags['schema'] ?? 'src/env.ts'
      const outputPath = flags['output'] ?? '.env.example'
      const schema = await loadSchema(schemaPath, importer)
      await runGenerate({ schema, outputPath, prefix: flags['prefix'] })
      return 0
    }

    case 'check': {
      const flags = parseArgs(command, args, ['schema', 'env', 'prefix'])
      const schemaPath = flags['schema'] ?? 'src/env.ts'
      const envPath = flags['env'] ?? '.env'
      if (!existsSync(resolve(process.cwd(), envPath))) {
        // An explicit --env path that doesn't exist is almost certainly a typo
        if (flags['env'] !== undefined) {
          fail(
            `[envcase] Env file not found: ${envPath}\n` + '  💡 Check the path passed to --env.'
          )
        }
        console.error(
          `[envcase] ⚠️  No ${envPath} file found: checking against an empty environment (only defaults apply).\n` +
            '  💡 Pass --env <path> to check a different file.'
        )
      }
      const schema = await loadSchema(schemaPath, importer)
      const result = await runCheck({ schema, envPath, prefix: flags['prefix'] })
      console.log(formatCheckResult(result))
      return result.valid ? 0 : 1
    }

    case 'diff': {
      const flags = parseArgs(command, args, ['example', 'env'])
      const examplePath = flags['example'] ?? '.env.example'
      const envPath = flags['env'] ?? '.env'
      // Without a reference file there is nothing to compare: don't report "nothing missing"
      if (!existsSync(resolve(process.cwd(), examplePath))) {
        fail(
          `[envcase] ${examplePath} not found, so there is nothing to compare against.\n` +
            '  💡 Run `npx envcase generate` to create it, or pass --example <path>.'
        )
      }
      const result = await runDiff({ examplePath, envPath })
      console.log(formatDiffResult(result))
      // Only required variables fail the command; optional/defaulted ones are informational.
      return hasRequiredMissing(result) ? 1 : 0
    }

    case undefined:
    case 'help':
    case '--help':
    case '-h':
      console.log(USAGE)
      return 0

    default:
      console.error(`[envcase] Unknown command: ${command}\n\n${USAGE}`)
      return 1
  }
}

/**
 * Run the `envcase` CLI with the given arguments (`process.argv.slice(2)`).
 * Never rejects: errors are printed to stderr and reported as exit code 1.
 *
 * @param importer - Loads schema files; only tests pass anything but the default.
 * @returns The process exit code: 0 on success, 1 on failure.
 */
export async function runCli(argv: string[], importer: Importer = nativeImport): Promise<number> {
  const [command, ...args] = argv
  try {
    return await dispatch(command, args, importer)
  } catch (err) {
    if (isCliFailure(err)) {
      console.error(err.message)
    } else {
      console.error('[envcase] Unexpected error:', err)
    }
    return 1
  }
}
