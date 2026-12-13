import { readFile } from 'node:fs/promises'
import type { z } from 'zod'
import { defineEnv } from '../define.js'
import { EnvCaseError, type FieldError } from '../errors.js'

// ── .env file parser ──────────────────────────────────────────────────────

/**
 * Parse the text content of a `.env` file into a plain key→value object.
 *
 * - Ignores blank lines and `#` comment lines, and an optional `export ` prefix.
 * - Splits on the first `=` only, so values may contain `=`.
 * - Quoted values (`"..."` or `'...'`) are taken literally, `#` included;
 *   anything after the closing quote is ignored.
 * - In unquoted values, ` #` starts an inline comment, so a line copied from a
 *   generated `.env.example` (`PORT=3000  # number — default: 3000`) parses as `3000`.
 */
export function parseEnvFile(content: string): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = {}
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eqIdx = line.indexOf('=')
    if (eqIdx === -1) continue
    const key = line
      .slice(0, eqIdx)
      .trim()
      .replace(/^export\s+/, '')
    if (!key) continue
    result[key] = parseEnvValue(line.slice(eqIdx + 1))
  }
  return result
}

/** Parses the text after `=` (untrimmed, so ` #` comments can be told apart from `#` values). */
function parseEnvValue(rawValue: string): string {
  const value = rawValue.trim()
  const quote = value[0]
  if (quote === '"' || quote === "'") {
    const close = value.indexOf(quote, 1)
    if (close !== -1) return value.slice(1, close)
  }
  const commentMatch = /\s#/.exec(rawValue)
  return (commentMatch ? rawValue.slice(0, commentMatch.index) : rawValue).trim()
}

// ── Check result ──────────────────────────────────────────────────────────

export interface CheckResult {
  valid: boolean
  fields: FieldError[]
}

/**
 * Validate a plain source object against a Zod schema record.
 * Never throws — returns `{ valid, fields }`.
 *
 * @param prefix - Same as `defineEnv`'s `prefix` option: schema key `API_URL`
 *                 is read from `${prefix}API_URL`. Reported keys include the prefix,
 *                 so they match the names in the `.env` file.
 */
export function checkEnv(
  schema: Record<string, z.ZodTypeAny>,
  source: Record<string, string | undefined>,
  prefix = ''
): CheckResult {
  try {
    defineEnv(schema, { source, prefix })
    return { valid: true, fields: [] }
  } catch (err) {
    if (err instanceof EnvCaseError) {
      return {
        valid: false,
        fields: err.fields.map((field) => ({ ...field, key: `${prefix}${field.key}` })),
      }
    }
    throw err
  }
}

// ── Output formatting ─────────────────────────────────────────────────────

/**
 * Format a `CheckResult` as a human-readable string suitable for printing.
 */
export function formatCheckResult(result: CheckResult): string {
  if (result.valid) {
    return '[envcase] ✅ All environment variables are valid.'
  }

  const lines: string[] = ['[envcase] ❌ Validation failed:']
  for (const { key, message } of result.fields) {
    lines.push(`  ${key} → ${message}`)
  }
  lines.push('')
  lines.push('  💡 Fix the values above in your .env file, then run `npx envcase check` again.')
  return lines.join('\n')
}

// ── I/O layer ─────────────────────────────────────────────────────────────

export interface RunCheckOptions {
  /** The Zod schema record to validate against. */
  schema: Record<string, z.ZodTypeAny>
  /** Path to the `.env` file to read. Defaults to '.env'. */
  envPath?: string
  /** Prefix prepended to every schema key, as in `defineEnv`'s `prefix` option. */
  prefix?: string
}

/**
 * Read a `.env` file from disk, validate it against the schema, and return
 * a `CheckResult`. If the file does not exist, validates against an empty source
 * (fields with defaults will still pass).
 */
export async function runCheck(options: RunCheckOptions): Promise<CheckResult> {
  const { schema, envPath = '.env', prefix } = options

  let source: Record<string, string | undefined> = {}
  try {
    const content = await readFile(envPath, 'utf8')
    source = parseEnvFile(content)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    // File doesn't exist — validate against empty source so defaults still pass
  }

  return checkEnv(schema, source, prefix)
}
