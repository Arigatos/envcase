import type { z } from 'zod'

/**
 * Helpers for reading Zod schema internals in a way that works with both
 * Zod v3 (`_def.typeName`, e.g. "ZodBoolean") and Zod v4 (`_def.type`, e.g. "boolean").
 */

export type ZodDef = Record<string, unknown>

/** Returns the raw `_def` object of a Zod schema. */
export function getDef(validator: z.ZodTypeAny): ZodDef {
  return validator._def as unknown as ZodDef
}

/**
 * Returns a normalised, lower-case type name for a schema def:
 * "ZodBoolean" (v3) and "boolean" (v4) both become "boolean".
 */
export function getTypeName(def: ZodDef): string {
  // Check v4's `type` is a string first: in v3, `ZodArray`'s def has a `type`
  // property too, holding the element schema.
  const raw = [def['type'], def['typeName']].find((v): v is string => typeof v === 'string') ?? ''
  return raw.replace(/^Zod/, '').toLowerCase()
}

/**
 * Returns the schema wrapped by `validator`, if any:
 * - Default / Optional / Nullable / Catch / Readonly → `innerType`
 * - v3 Effects (refine/transform/preprocess) → `schema`
 * - v4 Pipe (transform/pipe) → `in`
 */
export function getInner(def: ZodDef): z.ZodTypeAny | undefined {
  const typeName = getTypeName(def)
  if (typeName === 'pipe' || typeName === 'pipeline') {
    return def['in'] as z.ZodTypeAny | undefined
  }
  return (def['innerType'] ?? def['schema']) as z.ZodTypeAny | undefined
}

/** Reads enum values from a ZodEnum def (v3: `values` array, v4: `entries` object). */
export function getEnumValues(def: ZodDef): string[] {
  if (Array.isArray(def['values'])) return def['values'] as string[]
  if (def['entries'] != null) return Object.values(def['entries'] as Record<string, string>)
  return []
}

/**
 * Walks through wrapper types until it finds a schema whose type name is in
 * `names`, returning its def. Returns `undefined` if none is found.
 */
export function findDef(validator: z.ZodTypeAny, names: string[]): ZodDef | undefined {
  let current: z.ZodTypeAny | undefined = validator
  // Guard against pathological self-referencing schemas
  for (let depth = 0; current != null && depth < 32; depth++) {
    const def = getDef(current)
    if (names.includes(getTypeName(def))) return def
    current = getInner(def)
  }
  return undefined
}
