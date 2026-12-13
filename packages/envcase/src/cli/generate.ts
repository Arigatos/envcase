import { writeFile } from 'node:fs/promises'
import type { z } from 'zod'
import { getDef, getEnumValues, getInner, getTypeName, type ZodDef } from '../zod-compat.js'

// ── Schema introspection ──────────────────────────────────────────────────

interface SchemaInfo {
  baseType: 'string' | 'number' | 'boolean' | 'enum' | 'unknown'
  isUrl: boolean
  enumValues: string[]
  isOptional: boolean
  hasDefault: boolean
  defaultValue: unknown
}

/**
 * Reads the default value from a ZodDefault def, compatible with v3 and v4.
 * v3: def.defaultValue is a function — must be called.
 * v4: def.defaultValue is the direct value (exposed as a getter).
 */
function getDefaultValue(def: ZodDef): unknown {
  const raw = def['defaultValue']
  return typeof raw === 'function' ? (raw as () => unknown)() : raw
}

/**
 * Detects whether a string schema has a URL validation, compatible with v3 and v4.
 * v3: def.checks contains { kind: 'url' }
 * v4 (z.string().url()): def.checks contains { _zod: { def: { check: 'string_format', format: 'url' } } }
 * v4 (z.url()): schema itself has _zod.def.format === 'url'
 */
function isUrlString(validator: z.ZodTypeAny, def: ZodDef): boolean {
  const checks = (def['checks'] as Array<Record<string, unknown>>) ?? []

  // v3: { kind: 'url' }
  if (checks.some((c) => c['kind'] === 'url')) return true

  // v4 z.string().url(): { _zod: { def: { check: 'string_format', format: 'url' } } }
  if (
    checks.some((c) => {
      const zodDef = (c['_zod'] as Record<string, unknown> | undefined)?.['def'] as
        Record<string, unknown> | undefined
      return zodDef?.['check'] === 'string_format' && zodDef?.['format'] === 'url'
    })
  )
    return true

  // v4 z.url(): the schema itself carries _zod.def.format === 'url'
  const schemaDef = (
    (validator as unknown as Record<string, unknown>)['_zod'] as Record<string, unknown> | undefined
  )?.['def'] as Record<string, unknown> | undefined
  return schemaDef?.['format'] === 'url'
}

function inspectSchema(validator: z.ZodTypeAny): SchemaInfo {
  const def = getDef(validator)
  const typeName = getTypeName(def)

  if (typeName === 'default') {
    const inner = inspectSchema(def['innerType'] as z.ZodTypeAny)
    return { ...inner, hasDefault: true, defaultValue: getDefaultValue(def) }
  }

  if (typeName === 'optional' || typeName === 'nullable') {
    const inner = inspectSchema(def['innerType'] as z.ZodTypeAny)
    return { ...inner, isOptional: true }
  }

  const base: Omit<SchemaInfo, 'baseType' | 'isUrl' | 'enumValues'> = {
    isOptional: false,
    hasDefault: false,
    defaultValue: undefined,
  }

  if (typeName === 'string') {
    return { ...base, baseType: 'string', isUrl: isUrlString(validator, def), enumValues: [] }
  }
  if (typeName === 'number') {
    return { ...base, baseType: 'number', isUrl: false, enumValues: [] }
  }
  if (typeName === 'boolean') {
    return { ...base, baseType: 'boolean', isUrl: false, enumValues: [] }
  }
  if (typeName === 'enum') {
    return { ...base, baseType: 'enum', isUrl: false, enumValues: getEnumValues(def) }
  }

  // Other wrappers (v3 effects from refine/transform, v4 pipe, catch, readonly…):
  // describe the input schema they wrap.
  const inner = getInner(def)
  if (inner != null) return inspectSchema(inner)

  return { ...base, baseType: 'unknown', isUrl: false, enumValues: [] }
}

// ── Line formatting ───────────────────────────────────────────────────────

/**
 * Quote a value when writing it unquoted would change how it is read back:
 * leading/trailing whitespace, a leading quote or `#`, or ` #` (which starts
 * an inline comment). Picks a quote character the value doesn't contain.
 */
function quoteIfNeeded(value: string): string {
  const needsQuotes = value !== value.trim() || /^["'#]/.test(value) || /\s#/.test(value)
  if (!needsQuotes) return value
  if (!value.includes('"')) return `"${value}"`
  if (!value.includes("'")) return `'${value}'`
  return value // contains both quote kinds: no safe quoting, leave as is
}

function formatLine(key: string, info: SchemaInfo): string {
  const value = info.hasDefault ? quoteIfNeeded(String(info.defaultValue)) : ''

  let typeDesc: string
  if (info.baseType === 'enum') {
    typeDesc = info.enumValues.map((v) => `"${v}"`).join(' | ')
  } else if (info.baseType === 'string' && info.isUrl) {
    typeDesc = 'string (url)'
  } else {
    typeDesc = info.baseType
  }

  let status: string
  if (info.isOptional) {
    status = 'optional'
  } else if (info.hasDefault) {
    status = `default: ${info.defaultValue}`
  } else {
    status = 'required'
  }

  return `${key}=${value}  # ${typeDesc} — ${status}`
}

// ── Public API ────────────────────────────────────────────────────────────

/**
 * Generate the string content for a `.env.example` file from a Zod schema record.
 * Each key produces one line: `KEY=<default>  # <type> — <required|optional|default: X>`
 *
 * @param prefix - Prepended to every key, matching `defineEnv`'s `prefix` option
 *                 (e.g. `'VITE_'` turns schema key `API_URL` into `VITE_API_URL`).
 */
export function generateContent(schema: Record<string, z.ZodTypeAny>, prefix = ''): string {
  const lines: string[] = []
  for (const [key, validator] of Object.entries(schema)) {
    const info = inspectSchema(validator)
    lines.push(formatLine(`${prefix}${key}`, info))
  }
  return lines.join('\n') + '\n'
}

export interface RunGenerateOptions {
  /** The Zod schema record to generate from. */
  schema: Record<string, z.ZodTypeAny>
  /** Path to write the .env.example file. Defaults to '.env.example'. */
  outputPath?: string
  /** Prefix prepended to every key, as in `defineEnv`'s `prefix` option. */
  prefix?: string
}

/**
 * Write a `.env.example` file generated from the given Zod schema.
 */
export async function runGenerate(options: RunGenerateOptions): Promise<void> {
  const { schema, outputPath = '.env.example', prefix } = options
  const content = generateContent(schema, prefix)
  await writeFile(outputPath, content, 'utf8')
  console.log(`[envcase] ✅ Generated ${outputPath}`)
}
