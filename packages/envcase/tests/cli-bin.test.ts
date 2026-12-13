import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// End-to-end tests of the built `envcase` bin (dist/cli/index.js), which is
// the only place `process.argv` and `process.exit` are wired up. src/cli/index.ts
// is excluded from coverage because it runs in this child process.
// CI builds before testing; locally these tests are skipped until `bun run build`.

const CLI = resolve(__dirname, '../dist/cli/index.js')
const built = existsSync(CLI)

function isInstalled(name: string): boolean {
  try {
    createRequire(CLI).resolve(name)
    return true
  } catch {
    return false
  }
}

if (!built && process.env['CI']) {
  throw new Error(`${CLI} is missing: run "bun run build" before the tests`)
}

function run(
  args: string[],
  cwd: string
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

describe.skipIf(!built)('envcase bin (built CLI)', () => {
  let dir: string

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'envcase-bin-'))
    // The schema file needs no imports: the CLI only reads its `schema` export.
    // Plain objects stand in for Zod schemas, which generate describes as "unknown".
    writeFileSync(join(dir, 'schema.mjs'), 'export const schema = { A: { _def: {} } }\n')
  })

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('is executable with a node shebang', () => {
    expect(readFileSync(CLI, 'utf8').startsWith('#!/usr/bin/env node\n')).toBe(true)
  })

  it('prints usage and exits 0 without arguments', () => {
    const { status, stdout } = run([], dir)
    expect(status).toBe(0)
    expect(stdout).toContain('Usage:')
  })

  it('passes argv to the command and exits 0 on success', () => {
    const { status, stdout } = run(['generate', '--schema', 'schema.mjs', '--output', 'out'], dir)
    expect(status).toBe(0)
    expect(stdout).toContain('Generated out')
    expect(readFileSync(join(dir, 'out'), 'utf8')).toBe('A=  # unknown — required\n')
  })

  it('exits 1 with the message on stderr when the command fails', () => {
    const { status, stderr } = run(['frobnicate'], dir)
    expect(status).toBe(1)
    expect(stderr).toContain('[envcase] Unknown command: frobnicate')
  })

  it('exits 1 when diff finds a missing required variable', () => {
    writeFileSync(join(dir, '.env.example'), 'A=  # string — required\n')
    const { status, stdout } = run(['diff'], dir)
    expect(status).toBe(1)
    expect(stdout).toContain('+ A  (required)')
  })

  it.skipIf(isInstalled('jiti'))(
    'explains how to load TypeScript when Node cannot and jiti is missing',
    () => {
      // Node rejects unknown extensions with ERR_UNKNOWN_FILE_EXTENSION, the same
      // error older Node versions give for .ts files. jiti is not installed here.
      writeFileSync(join(dir, 'schema.weird'), 'export const schema = {}\n')
      const { status, stderr } = run(['check', '--schema', 'schema.weird'], dir)
      expect(status).toBe(1)
      expect(stderr).toContain('[envcase] Cannot load TypeScript file')
      expect(stderr).toContain('install `jiti`')
    }
  )
})
