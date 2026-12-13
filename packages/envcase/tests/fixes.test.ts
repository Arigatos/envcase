import { describe, it, expect, vi, afterEach } from 'vitest'
import { z as z3 } from 'zod/v3'
import { z as z4 } from 'zod'
import { defineEnv } from '../src/index.js'
import { EnvCaseError } from '../src/errors.js'
import { nodeAdapter } from '../src/adapters/node.js'
import { parseEnvFile, checkEnv } from '../src/cli/check.js'
import { generateContent } from '../src/cli/generate.js'
import { parseExampleFile, hasRequiredMissing } from '../src/cli/diff.js'

function catchEnvError(fn: () => unknown): EnvCaseError {
  try {
    fn()
  } catch (e) {
    if (e instanceof EnvCaseError) return e
    throw e
  }
  throw new Error('expected EnvCaseError')
}

// ── Zod v3 and v4 behave the same ─────────────────────────────────────────

describe.each([
  ['zod v3', z3 as unknown as typeof z3],
  ['zod v4', z4 as unknown as typeof z3],
])('defineEnv — %s', (_name, z) => {
  it('reports missing vars as "Required but missing" with an .env hint', () => {
    const err = catchEnvError(() =>
      defineEnv({ A: z.string(), MODE: z.enum(['dev', 'prod']) }, { source: {} })
    )
    expect(err.fields).toEqual([
      { key: 'A', message: 'Required but missing', kind: 'missing', envHint: undefined },
      { key: 'MODE', message: 'Required but missing', kind: 'missing', envHint: 'dev|prod' },
    ])
    expect(err.message).toContain('💡 Add these to your .env file:')
    expect(err.message).toContain('MODE=dev|prod')
  })

  it('formats enum errors with the received value', () => {
    const err = catchEnvError(() =>
      defineEnv({ MODE: z.enum(['dev', 'prod']) }, { source: { MODE: 'staging' } })
    )
    expect(err.fields[0]).toMatchObject({
      kind: 'invalid',
      message: 'Expected "dev" | "prod", got "staging"',
    })
  })

  it('formats number errors with the raw input', () => {
    const err = catchEnvError(() =>
      defineEnv({ PORT: z.coerce.number() }, { source: { PORT: 'not-a-number' } })
    )
    expect(err.fields[0].message).toBe('Expected number, got "not-a-number"')
  })

  it('coerces env-style booleans case-insensitively', () => {
    const env = defineEnv(
      {
        A: z.coerce.boolean(),
        B: z.coerce.boolean(),
        C: z.coerce.boolean().default(true),
        D: z.coerce.boolean().optional(),
        E: z.coerce.boolean(),
      },
      { source: { A: 'FALSE', B: 'Yes', C: 'off', D: 'ON', E: ' 0 ' } }
    )
    expect(env).toEqual({ A: false, B: true, C: false, D: true, E: false })
  })

  it('treats empty strings as missing so defaults apply', () => {
    const env = defineEnv(
      { PORT: z.coerce.number().default(3000), DSN: z.string().optional() },
      { source: { PORT: '', DSN: '' } }
    )
    expect(env).toEqual({ PORT: 3000, DSN: undefined })
  })

  it('reports an empty required var as missing', () => {
    const err = catchEnvError(() => defineEnv({ URL: z.string().url() }, { source: { URL: '' } }))
    expect(err.fields[0].kind).toBe('missing')
  })

  it('keeps empty strings when emptyStringAsUndefined is false', () => {
    const env = defineEnv({ S: z.string() }, { source: { S: '' }, emptyStringAsUndefined: false })
    expect(env.S).toBe('')
  })

  it('generate describes schemas the same way', () => {
    const content = generateContent({
      URL: z.string().url(),
      PORT: z.coerce.number().default(3000),
      MODE: z.enum(['dev', 'prod']),
      FLAG: z.coerce.boolean().optional(),
    })
    expect(content).toBe(
      'URL=  # string (url) — required\n' +
        'PORT=3000  # number — default: 3000\n' +
        'MODE=  # "dev" | "prod" — required\n' +
        'FLAG=  # boolean — optional\n'
    )
  })

  it('generate sees through refine/transform', () => {
    const content = generateContent({
      PORT: z.coerce.number().refine((n) => n > 0),
      NAME: z.string().transform((s) => s.toUpperCase()),
    })
    expect(content).toContain('PORT=  # number — required')
    expect(content).toContain('NAME=  # string — required')
  })
})

// ── onError typing and freezing ───────────────────────────────────────────

describe('defineEnv — onError result', () => {
  afterEach(() => vi.restoreAllMocks())

  it('returns a frozen partial object in silent mode', () => {
    const env = defineEnv(
      { A: z3.string(), B: z3.string() },
      { source: { A: 'ok' }, onError: 'silent' }
    )
    // Typed as Partial: B may be undefined
    const b: string | undefined = env.B
    expect(b).toBeUndefined()
    expect(env.A).toBe('ok')
    expect(Object.isFrozen(env)).toBe(true)
  })

  it('does not throw while the CLI is loading a schema file', () => {
    const key = Symbol.for('envcase.cli-loading')
    const g = globalThis as Record<symbol, unknown>
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    g[key] = true
    try {
      expect(() => defineEnv({ A: z3.string() }, { source: {} })).not.toThrow()
      expect(warn).not.toHaveBeenCalled()
    } finally {
      delete g[key]
    }
    expect(() => defineEnv({ A: z3.string() }, { source: {} })).toThrow(EnvCaseError)
  })

  it('does not throw while the CLI is loading, even if the adapter is unavailable', () => {
    // e.g. adapter: 'vite' imported by the CLI under plain Node has no import.meta.env
    const key = Symbol.for('envcase.cli-loading')
    const g = globalThis as Record<symbol, unknown>
    g[key] = true
    try {
      expect(defineEnv({ A: z3.string().default('x') }, { adapter: 'deno' })).toEqual({ A: 'x' })
      expect(() => defineEnv({ A: z3.string() }, { adapter: 'custom' })).not.toThrow()
    } finally {
      delete g[key]
    }
    expect(() => defineEnv({ A: z3.string() }, { adapter: 'deno' })).toThrow(
      /requires a Deno runtime/
    )
    expect(() => defineEnv({ A: z3.string() }, { adapter: 'custom' })).toThrow(/requires a source/)
  })
})

// ── node adapter outside Node ─────────────────────────────────────────────

describe('nodeAdapter — no process.env', () => {
  it('throws an [envcase] error with a tip', () => {
    vi.stubGlobal('process', undefined)
    try {
      expect(() => nodeAdapter()).toThrow(/\[envcase\] process\.env is not available[\s\S]*💡/)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

// ── .env parsing ──────────────────────────────────────────────────────────

describe('parseEnvFile — comments, quotes, export', () => {
  it('strips inline comments from unquoted values', () => {
    expect(parseEnvFile('PORT=3000  # number — default: 3000')).toEqual({ PORT: '3000' })
  })

  it('parses an empty value followed by a comment as empty', () => {
    expect(parseEnvFile('URL=  # string (url) — required')).toEqual({ URL: '' })
  })

  it('keeps # that is not preceded by whitespace', () => {
    expect(parseEnvFile('COLOR=#fff\nURL=https://x.dev/a#frag')).toEqual({
      COLOR: '#fff',
      URL: 'https://x.dev/a#frag',
    })
  })

  it('keeps # inside quotes and ignores text after the closing quote', () => {
    expect(parseEnvFile('A="a # b"  # c\nB=\'x#y\'')).toEqual({ A: 'a # b', B: 'x#y' })
  })

  it('supports the export prefix and CRLF line endings', () => {
    expect(parseEnvFile('export A=1\r\nB=2\r\n')).toEqual({ A: '1', B: '2' })
  })

  it('a generated .env.example copied to .env passes check', () => {
    const schema = {
      PORT: z3.coerce.number().default(3000),
      DEBUG: z3.coerce.boolean().default(false),
    }
    const source = parseEnvFile(generateContent(schema))
    expect(checkEnv(schema, source)).toEqual({ valid: true, fields: [] })
  })
})

// ── diff ──────────────────────────────────────────────────────────────────

describe('diff — example parsing and exit status', () => {
  it('reads status even when the default value contains #', () => {
    expect(parseExampleFile('COLOR=#fff  # string — default: #fff')).toEqual([
      { key: 'COLOR', status: { kind: 'default', value: '#fff' } },
    ])
  })

  it('only required missing entries fail', () => {
    expect(
      hasRequiredMissing({
        missing: [
          { key: 'A', status: { kind: 'optional' } },
          { key: 'B', status: { kind: 'default', value: '1' } },
        ],
      })
    ).toBe(false)
    expect(hasRequiredMissing({ missing: [{ key: 'C', status: { kind: 'required' } }] })).toBe(true)
  })
})

// ── unrecognised boolean strings ──────────────────────────────────────────

describe.each([
  ['zod v3', z3 as unknown as typeof z3],
  ['zod v4', z4 as unknown as typeof z3],
])('defineEnv — invalid booleans (%s)', (_name, z) => {
  it.each(['maybe', 'tru', 'enabled', '2'])(
    'rejects "%s" instead of coercing it to true',
    (val) => {
      const err = catchEnvError(() =>
        defineEnv({ FLAG: z.coerce.boolean() }, { source: { FLAG: val } })
      )
      expect(err.fields).toEqual([
        {
          key: 'FLAG',
          kind: 'invalid',
          message: `Expected boolean (true/false, 1/0, yes/no, on/off), got "${val}"`,
        },
      ])
      expect(err.message).toContain('💡 Check your .env file and fix the values above.')
    }
  )

  it('rejects invalid values even when the field has a default or is optional', () => {
    const err = catchEnvError(() =>
      defineEnv(
        { A: z.coerce.boolean().default(false), B: z.coerce.boolean().optional() },
        { source: { A: 'nope', B: 'yep' } }
      )
    )
    expect(err.fields.map((f) => f.key)).toEqual(['A', 'B'])
  })

  it('still applies defaults when the value is absent or empty', () => {
    const env = defineEnv(
      { A: z.coerce.boolean().default(true), B: z.coerce.boolean().optional() },
      { source: { A: '' } }
    )
    expect(env).toEqual({ A: true, B: undefined })
  })

  it('leaves non-coerced z.boolean() to Zod', () => {
    const err = catchEnvError(() => defineEnv({ FLAG: z.boolean() }, { source: { FLAG: 'true' } }))
    expect(err.fields[0].kind).toBe('invalid')
  })
})

// ── generate: values that need quoting survive a round trip ───────────────

describe('generateContent — quoting defaults', () => {
  it.each([
    ['hello world # not a comment', '"hello world # not a comment"'],
    ['#fff', '"#fff"'],
    ['  padded  ', '"  padded  "'],
    ['say "hi" # x', `'say "hi" # x'`],
    ['plain', 'plain'],
    ['a#b', 'a#b'],
  ])('writes %j as %s and parses it back unchanged', (value, written) => {
    const content = generateContent({ V: z3.string().default(value) })
    expect(content.startsWith(`V=${written}  # string`)).toBe(true)
    expect(parseEnvFile(content).V).toBe(value)
  })

  it('leaves a value unquoted when it needs quoting but contains both quote kinds', () => {
    const content = generateContent({ V: z3.string().default(`it's "x" # y`) })
    expect(content.startsWith(`V=it's "x" # y  # string`)).toBe(true)
  })

  it('does not quote a value with both quote kinds that needs no quoting', () => {
    const content = generateContent({ V: z3.string().default(`it's "x"`) })
    expect(content.startsWith(`V=it's "x"  # string`)).toBe(true)
  })

  it('diff still reads the status after a quoted default', () => {
    const content = generateContent({ V: z3.string().default('a # b') })
    expect(parseExampleFile(content)).toEqual([
      { key: 'V', status: { kind: 'default', value: 'a # b' } },
    ])
  })
})
