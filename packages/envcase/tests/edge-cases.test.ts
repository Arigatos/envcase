import { describe, it, expect, vi, afterEach } from 'vitest'
import { z as z3 } from 'zod/v3'
import { z as z4 } from 'zod'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineEnv } from '../src/index.js'
import { EnvCaseError } from '../src/errors.js'
import { findDef, getEnumValues, getInner, getTypeName, type ZodDef } from '../src/zod-compat.js'
import { checkEnv, parseEnvFile, runCheck } from '../src/cli/check.js'
import { parseExampleFile, runDiff } from '../src/cli/diff.js'
import { generateContent } from '../src/cli/generate.js'

function catchEnvError(fn: () => unknown): EnvCaseError {
  try {
    fn()
  } catch (e) {
    if (e instanceof EnvCaseError) return e
    throw e
  }
  throw new Error('expected EnvCaseError')
}

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'envcase-edge-'))
}

// ── Zod v3 and v4 ─────────────────────────────────────────────────────────

describe.each([
  ['zod v3', z3 as unknown as typeof z3, 'Invalid url'],
  ['zod v4', z4 as unknown as typeof z3, 'Invalid URL'],
])('%s', (_name, z, invalidUrlMessage) => {
  it('defineEnv falls back to Zod’s own message for other issue kinds', () => {
    const err = catchEnvError(() =>
      defineEnv({ API_URL: z.string().url() }, { source: { API_URL: 'not a url' } })
    )
    expect(err.fields).toEqual([
      { key: 'API_URL', kind: 'invalid', message: invalidUrlMessage, envHint: undefined },
    ])
    expect(err.message).toContain(`API_URL`)
    expect(err.message).toContain(invalidUrlMessage)
  })

  it('defineEnv handles array schemas behind preprocess', () => {
    const schema = {
      HOSTS: z.preprocess((v) => String(v).split(','), z.array(z.string())),
    }
    expect(defineEnv(schema, { source: { HOSTS: 'a,b' } })).toEqual({ HOSTS: ['a', 'b'] })
  })

  it('generate describes array and other unsupported schemas as "unknown"', () => {
    const content = generateContent({
      HOSTS: z.preprocess((v) => String(v).split(','), z.array(z.string())),
      LIST: z.array(z.string()),
      MODE: z.literal('fixed'),
    })
    expect(content).toBe(
      'HOSTS=  # unknown — required\n' +
        'LIST=  # unknown — required\n' +
        'MODE=  # unknown — required\n'
    )
  })

  it('checkEnv rethrows errors that are not validation failures', () => {
    const schema = {
      A: z.string().refine(() => {
        throw new Error('refinement exploded')
      }),
    }
    expect(() => checkEnv(schema, { A: 'x' })).toThrow('refinement exploded')
  })

  it('zod-compat reads enum values from a real enum def', () => {
    const def = findDef(z.enum(['a', 'b']).optional(), ['enum'])
    expect(def).toBeDefined()
    expect(getEnumValues(def as ZodDef)).toEqual(['a', 'b'])
  })
})

// ── defineEnv auto-detection without Vite ────────────────────────────────

describe('defineEnv — auto-detect falls back to process.env', () => {
  afterEach(() => {
    vi.doUnmock('../src/adapters/vite.js')
    vi.resetModules()
    delete process.env.ENVCASE_AUTO_NODE
  })

  it('reads process.env when neither Deno nor import.meta.env is available', async () => {
    // Under vitest import.meta.env always exists, so simulate a plain Node runtime.
    vi.resetModules()
    vi.doMock('../src/adapters/vite.js', async (importOriginal) => ({
      ...(await importOriginal<typeof import('../src/adapters/vite.js')>()),
      viteEnvIfAvailable: (): undefined => undefined,
    }))
    const { defineEnv: freshDefineEnv } = await import('../src/define.js')
    process.env.ENVCASE_AUTO_NODE = '8080'
    const env = freshDefineEnv({ ENVCASE_AUTO_NODE: z3.coerce.number() })
    expect(env.ENVCASE_AUTO_NODE).toBe(8080)
  })
})

// ── zod-compat on unusual defs ────────────────────────────────────────────

describe('zod-compat — defensive paths', () => {
  it('getTypeName returns "" for a def without a type name', () => {
    expect(getTypeName({})).toBe('')
  })

  it('getTypeName ignores a non-string `type` (zod v3 ZodArray stores its element there)', () => {
    expect(getTypeName(z3.array(z3.string())._def as unknown as ZodDef)).toBe('array')
    expect(getTypeName({ type: 'pipe' })).toBe('pipe')
  })

  it('getEnumValues returns [] for a def with neither `values` nor `entries`', () => {
    expect(getEnumValues({ type: 'enum' })).toEqual([])
  })

  it('getInner follows the input side of a zod v4 pipe', () => {
    const schema = z4.string().transform((s) => s.length)
    const inner = getInner(schema._def as unknown as ZodDef)
    expect(getTypeName((inner as unknown as { _def: ZodDef })._def)).toBe('string')
  })

  it('findDef stops on self-referencing schemas instead of looping forever', () => {
    const loop: { _def: ZodDef } = { _def: { typeName: 'ZodOptional' } }
    loop._def['innerType'] = loop
    expect(findDef(loop as unknown as z3.ZodTypeAny, ['string'])).toBeUndefined()
  })
})

// ── parseEnvFile / parseExampleFile edge cases ───────────────────────────

describe('parseEnvFile — malformed lines', () => {
  it('skips lines without "=" and lines with an empty key', () => {
    expect(parseEnvFile('JUST_A_WORD\n=value\n  = other\nA=1')).toEqual({ A: '1' })
  })

  it('keeps an unclosed quote as part of the value', () => {
    expect(parseEnvFile('A="abc\nB=\'x')).toEqual({ A: '"abc', B: "'x" })
  })
})

describe('parseExampleFile — lines without status comments', () => {
  it('treats entries without a comment, or without "— status", as required', () => {
    expect(parseExampleFile('NO_EQUALS_SIGN\nA=\nB=1  # just a note\nC=#not-a-comment')).toEqual([
      { key: 'A', status: { kind: 'required' } },
      { key: 'B', status: { kind: 'required' } },
      { key: 'C', status: { kind: 'required' } },
    ])
  })
})

// ── File I/O errors other than "file not found" ──────────────────────────

describe('runCheck / runDiff — unreadable files', () => {
  let dir: string | undefined

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = undefined
  })

  it('runCheck rethrows read errors other than ENOENT', async () => {
    dir = makeTempDir()
    // A directory can't be read as a file: EISDIR, not ENOENT.
    await expect(runCheck({ schema: { A: z3.string() }, envPath: dir })).rejects.toMatchObject({
      code: 'EISDIR',
    })
  })

  it('runDiff rethrows read errors other than ENOENT for .env.example', async () => {
    dir = makeTempDir()
    await expect(
      runDiff({ examplePath: dir, envPath: join(dir, 'missing.env') })
    ).rejects.toMatchObject({ code: 'EISDIR' })
  })

  it('runDiff rethrows read errors other than ENOENT for .env', async () => {
    dir = makeTempDir()
    const examplePath = join(dir, '.env.example')
    writeFileSync(examplePath, 'A=  # string — required\n')
    await expect(runDiff({ examplePath, envPath: dir })).rejects.toMatchObject({ code: 'EISDIR' })
  })
})

describe('runDiff — default paths', () => {
  const originalCwd = process.cwd()
  let dir: string | undefined

  afterEach(() => {
    process.chdir(originalCwd)
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = undefined
  })

  it('reads .env.example and .env from the current directory when no options are given', async () => {
    dir = makeTempDir()
    writeFileSync(join(dir, '.env.example'), 'A=  # string — required\nB=  # string — optional\n')
    writeFileSync(join(dir, '.env'), 'B=1\n')
    process.chdir(dir)
    expect(await runDiff()).toEqual({ missing: [{ key: 'A', status: { kind: 'required' } }] })
  })
})
