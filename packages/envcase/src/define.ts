import type { z } from 'zod'
import { EnvCaseError, type FieldError } from './errors.js'
import { nodeAdapter } from './adapters/node.js'
import { viteAdapter, viteEnvIfAvailable } from './adapters/vite.js'
import { denoAdapter } from './adapters/deno.js'
import { findDef, getEnumValues } from './zod-compat.js'

/**
 * Set on `globalThis` by the `envcase` CLI while it imports a schema file, so
 * that a module-level `defineEnv(schema)` call in that file does not throw
 * before the CLI gets a chance to validate the `.env` file itself.
 * `Symbol.for` makes it work even if the CLI and the user's code load
 * different copies of envcase.
 */
const CLI_LOADING = Symbol.for('envcase.cli-loading')

const TRUE_STRINGS = new Set(['true', '1', 'yes', 'on'])
const FALSE_STRINGS = new Set(['false', '0', 'no', 'off'])

/**
 * Detect whether a Zod type (including wrapped types like Default/Optional)
 * will coerce a value to boolean, so we can preprocess "false"/"0" correctly.
 * Zod's Boolean() coercion treats any non-empty string as true.
 */
function isCoerceBoolean(validator: z.ZodTypeAny): boolean {
  const def = findDef(validator, ['boolean'])
  return def != null && def['coerce'] === true
}

/**
 * Convert an env-style boolean string (case-insensitive) before Zod coercion:
 * true/1/yes/on → true, false/0/no/off → false. Returns `null` for any other
 * string, since Zod's `Boolean()` coercion would silently turn it into `true`.
 */
function parseEnvBoolean(value: string): boolean | null {
  const normalized = value.trim().toLowerCase()
  if (FALSE_STRINGS.has(normalized)) return false
  if (TRUE_STRINGS.has(normalized)) return true
  return null
}

/**
 * Infers the output type from a Zod schema record.
 * Each key maps to the inferred TypeScript type of its Zod validator.
 */
export type InferEnv<T extends Record<string, z.ZodTypeAny>> = {
  [K in keyof T]: z.infer<T[K]>
}

/** Options accepted by {@link defineEnv}. */
export interface DefineEnvOptions {
  /** Which runtime adapter to use. Defaults to auto-detect (Deno → Vite → Node). */
  adapter?: 'node' | 'vite' | 'deno' | 'custom'
  /** Custom env source. Required for `adapter: 'custom'`; on its own it also overrides auto-detection. */
  source?: Record<string, string | undefined>
  /** Prefix prepended to every schema key when reading the source (e.g. "VITE_" or "NEXT_PUBLIC_"). */
  prefix?: string
  /**
   * Behaviour on validation error. Defaults to `'throw'`.
   * With `'warn'` or `'silent'` the result may be missing invalid fields, so it is typed as `Partial`.
   */
  onError?: 'throw' | 'warn' | 'silent'
  /**
   * Treat empty strings (e.g. `PORT=` in a .env file) as missing, so defaults
   * apply and required vars are reported as missing. Defaults to `true`.
   */
  emptyStringAsUndefined?: boolean
}

/**
 * The return type of {@link defineEnv}: the fully-typed env, or a `Partial`
 * of it when `onError` is `'warn'` or `'silent'` (invalid fields are omitted).
 */
export type DefineEnvResult<
  T extends Record<string, z.ZodTypeAny>,
  O extends DefineEnvOptions | undefined,
> = O extends { onError: 'warn' | 'silent' } ? Partial<InferEnv<T>> : InferEnv<T>

function humanizeIssue(issue: z.ZodIssue, rawValue: unknown): string {
  const i = issue as unknown as Record<string, unknown>
  if (issue.code === 'invalid_type') {
    return `Expected ${String(i['expected'])}, got "${String(rawValue)}"`
  }
  // v3: invalid_enum_value + options, v4: invalid_value + values
  const options = (i['options'] ?? i['values']) as unknown[] | undefined
  if (
    (i['code'] === 'invalid_enum_value' || i['code'] === 'invalid_value') &&
    Array.isArray(options)
  ) {
    return `Expected ${options.map((o) => `"${String(o)}"`).join(' | ')}, got "${String(rawValue)}"`
  }
  return issue.message
}

/**
 * Extract a .env-style value hint from a Zod schema.
 * e.g. ZodEnum → "development|staging|production"
 */
function extractEnvHint(validator: z.ZodTypeAny): string | undefined {
  const def = findDef(validator, ['enum'])
  return def != null ? getEnumValues(def).join('|') : undefined
}

function resolveSource(options?: DefineEnvOptions): Record<string, string | undefined> {
  const { adapter, source } = options ?? {}

  if (adapter === 'custom') {
    if (source == null) {
      throw new Error(
        '[envcase] adapter: "custom" requires a source object.\n' +
          '  💡 Pass { adapter: "custom", source: { MY_VAR: "value", ... } }.'
      )
    }
    return source
  }

  if (adapter === 'node') return nodeAdapter()
  if (adapter === 'vite') return viteAdapter()
  if (adapter === 'deno') return denoAdapter()

  // source alone (without adapter: 'custom') is a convenience shorthand
  if (source != null) return source

  // Auto-detect runtime: Deno → Vite → Node
  const g = globalThis as { Deno?: unknown }
  if (typeof g.Deno !== 'undefined') return denoAdapter()
  const viteEnv = viteEnvIfAvailable()
  if (viteEnv) return viteAdapter(viteEnv)

  return nodeAdapter()
}

/**
 * Define and validate environment variables against a Zod schema.
 * Returns a fully-typed, frozen object containing the parsed values.
 *
 * All failing fields are collected and reported together in a single
 * {@link EnvCaseError} with human-readable messages.
 *
 * @param schema - Record of Zod validators keyed by env var name.
 * @param options - Optional configuration (adapter, source, prefix, onError, ...).
 * @throws {EnvCaseError} When validation fails and `onError` is `'throw'` (the default).
 *
 * @example
 * ```ts
 * export const env = defineEnv({
 *   PORT: z.coerce.number().default(3000),
 *   NODE_ENV: z.enum(['development', 'production']),
 * })
 * ```
 */
export function defineEnv<
  T extends Record<string, z.ZodTypeAny>,
  O extends DefineEnvOptions | undefined = undefined,
>(schema: T, options?: O): DefineEnvResult<T, O> {
  const { prefix, emptyStringAsUndefined = true } = options ?? {}
  const cliLoading = (globalThis as Record<symbol, unknown>)[CLI_LOADING] === true
  const onError = cliLoading ? 'silent' : (options?.onError ?? 'throw')

  // While the CLI imports a schema file, the runtime source may not exist at
  // all (e.g. `adapter: 'vite'` outside Vite has no import.meta.env). The CLI
  // validates the .env file itself, so fall back to an empty source.
  let raw: Record<string, string | undefined>
  try {
    raw = resolveSource(options)
  } catch (err) {
    if (!cliLoading) throw err
    raw = {}
  }

  // Validate each field individually to collect all errors at once
  const fieldErrors: FieldError[] = []
  const parsed: Record<string, unknown> = {}

  for (const [key, validator] of Object.entries(schema)) {
    let value = raw[prefix ? `${prefix}${key}` : key]
    if (emptyStringAsUndefined && value === '') value = undefined

    let input: unknown = value
    if (value !== undefined && isCoerceBoolean(validator)) {
      input = parseEnvBoolean(value)
      if (input === null) {
        fieldErrors.push({
          key,
          message: `Expected boolean (true/false, 1/0, yes/no, on/off), got "${value}"`,
          kind: 'invalid',
        })
        continue
      }
    }

    const result = validator.safeParse(input)
    if (result.success) {
      parsed[key] = result.data
      continue
    }

    // Any failure on an absent value means "missing". Checking the input
    // rather than issue codes works across Zod versions (v4 reports a
    // missing enum as `invalid_value`, not `invalid_type`).
    const firstIssue = result.error.issues[0]
    const missing = value === undefined
    fieldErrors.push({
      key,
      message: missing ? 'Required but missing' : humanizeIssue(firstIssue, value),
      kind: missing ? 'missing' : 'invalid',
      envHint: missing ? extractEnvHint(validator) : undefined,
    })
  }

  if (fieldErrors.length > 0) {
    const error = new EnvCaseError(fieldErrors)
    if (onError === 'throw') throw error
    if (onError === 'warn') console.warn(error.message)
  }

  return Object.freeze(parsed) as DefineEnvResult<T, O>
}
