/**
 * CLI entry point for the `envcase` command.
 * Dispatches to generate, check, and diff subcommands.
 *
 * Usage:
 *   npx envcase generate [--schema <path>] [--output <path>]
 *   npx envcase check [--schema <path>] [--env <path>]
 *   npx envcase diff [--example <path>] [--env <path>]
 */

import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ZodTypeAny } from 'zod'
import { runGenerate } from './generate.js'
import { runCheck, formatCheckResult } from './check.js'
import { runDiff, formatDiffResult, hasRequiredMissing } from './diff.js'

const [, , command, ...args] = process.argv

/** Same symbol `defineEnv` checks: while set, it never throws or warns. */
const CLI_LOADING = Symbol.for('envcase.cli-loading')

/** Parses `--flag value` and `--flag=value` pairs. */
function parseArgs(argv: string[]): Record<string, string> {
  const result: Record<string, string> = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) continue
    const eqIdx = arg.indexOf('=')
    if (eqIdx !== -1) {
      result[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1)
    } else if (i + 1 < argv.length) {
      result[arg.slice(2)] = argv[++i]
    }
  }
  return result
}

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

/**
 * Import a module, falling back to `jiti` (if the user has it installed) for
 * TypeScript files on Node versions without built-in type stripping.
 */
async function importModule(absPath: string): Promise<Record<string, unknown>> {
  try {
    return (await import(pathToFileURL(absPath).href)) as Record<string, unknown>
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

async function loadSchema(schemaPath: string): Promise<Record<string, ZodTypeAny>> {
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
    mod = await importModule(absPath)
  } catch (err) {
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
  envcase generate [--schema src/env.ts] [--output .env.example]
  envcase check    [--schema src/env.ts] [--env .env]
  envcase diff     [--example .env.example] [--env .env]`

async function main(): Promise<void> {
  switch (command) {
    case 'generate': {
      const flags = parseArgs(args)
      const schemaPath = flags['schema'] ?? 'src/env.ts'
      const outputPath = flags['output'] ?? '.env.example'
      const schema = await loadSchema(schemaPath)
      await runGenerate({ schema, outputPath })
      break
    }

    case 'check': {
      const flags = parseArgs(args)
      const schemaPath = flags['schema'] ?? 'src/env.ts'
      const envPath = flags['env'] ?? '.env'
      const schema = await loadSchema(schemaPath)
      const result = await runCheck({ schema, envPath })
      console.log(formatCheckResult(result))
      if (!result.valid) process.exit(1)
      break
    }

    case 'diff': {
      const flags = parseArgs(args)
      const examplePath = flags['example'] ?? '.env.example'
      const envPath = flags['env'] ?? '.env'
      const result = await runDiff({ examplePath, envPath })
      console.log(formatDiffResult(result))
      // Only required variables fail the command; optional/defaulted ones are informational.
      if (hasRequiredMissing(result)) process.exit(1)
      break
    }

    case undefined:
    case 'help':
    case '--help':
    case '-h':
      console.log(USAGE)
      break

    default:
      console.error(`[envcase] Unknown command: ${command}\n\n${USAGE}`)
      process.exit(1)
  }
}

main().catch((err) => {
  console.error('[envcase] Unexpected error:', err)
  process.exit(1)
})
