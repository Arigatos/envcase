/**
 * Prepare an envcase release: bump the version, commit, and create an annotated tag.
 *
 *   bun run release patch            # 0.3.2 → 0.3.3
 *   bun run release minor            # 0.3.2 → 0.4.0
 *   bun run release major            # 0.3.2 → 1.0.0
 *   bun run release 1.0.0-beta.1     # explicit version (pre-releases go to the "next" dist-tag)
 *   bun run release patch --dry-run  # show what would happen, change nothing
 *
 * Then `git push --follow-tags` triggers .github/workflows/release.yml, which
 * stages the version on npm for approval (`npm stage approve <id>`).
 *
 * `npm version` can't be used here: it fails on the examples' `workspace:*`
 * dependencies, and it skips the git steps for packages in a subfolder.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const PKG_PATH = resolve(ROOT, 'packages/envcase/package.json')
const ROOT_README_PATH = resolve(ROOT, 'README.md')
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$/

function fail(message: string): never {
  console.error(`[release] ❌ ${message}`)
  process.exit(1)
}

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim()
}

/** Returns the next version for a bump keyword, or validates an explicit version. */
export function nextVersion(current: string, bump: string): string {
  const match = SEMVER.exec(current)
  if (!match) fail(`Current version "${current}" is not valid semver`)
  const [major, minor, patch] = match.slice(1, 4).map(Number)
  const isPrerelease = match[4] !== undefined

  switch (bump) {
    // Like npm: a pre-release of the target version is promoted, not skipped
    // (1.0.0-beta.1 → major/minor/patch all give 1.0.0)
    case 'major':
      return isPrerelease && minor === 0 && patch === 0 ? `${major}.0.0` : `${major + 1}.0.0`
    case 'minor':
      return isPrerelease && patch === 0 ? `${major}.${minor}.0` : `${major}.${minor + 1}.0`
    case 'patch':
      return isPrerelease ? `${major}.${minor}.${patch}` : `${major}.${minor}.${patch + 1}`
    default:
      if (!SEMVER.test(bump)) {
        fail(`Unknown bump "${bump}". Use patch, minor, major, or an explicit version like 1.2.3`)
      }
      return bump
  }
}

function main(): void {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  const bump = args.find((a) => !a.startsWith('--'))
  if (!bump) fail('Usage: bun run release <patch|minor|major|x.y.z> [--dry-run]')

  const pkgText = readFileSync(PKG_PATH, 'utf8')
  const current = (JSON.parse(pkgText) as { version: string }).version
  const version = nextVersion(current, bump)
  const tag = `v${version}`
  if (version === current) fail(`Version is already ${current}`)

  // ── Preconditions ──────────────────────────────────────────────────────
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD')
  if (branch !== 'main') fail(`Releases are cut from main (current branch: ${branch})`)

  if (git('status', '--porcelain', '--untracked-files=no') !== '') {
    fail('Working tree has uncommitted changes. Commit or stash them first.')
  }
  if (git('tag', '--list', tag) !== '') fail(`Tag ${tag} already exists`)

  console.log(`[release] ${current} → ${version} (tag ${tag})${dryRun ? '  [dry run]' : ''}`)
  if (dryRun) return

  // ── Checks: don't tag something CI will reject ─────────────────────────
  // Build first so the built-CLI tests run against fresh output instead of being skipped
  console.log('[release] Running typecheck, lint, build and tests…')
  for (const script of ['typecheck', 'lint', 'build', 'test']) {
    execFileSync('bun', ['run', script], { cwd: ROOT, stdio: 'inherit' })
  }

  // ── Bump (text replace keeps the file's formatting) ────────────────────
  const versionLine = `"version": "${current}"`
  if (!pkgText.includes(versionLine)) fail(`Could not find ${versionLine} in package.json`)
  writeFileSync(PKG_PATH, pkgText.replace(versionLine, `"version": "${version}"`))

  // Keep the version column in the root README's package table in sync
  // (the table is Prettier-aligned, so match any padding, then re-run Prettier to realign)
  const readme = readFileSync(ROOT_README_PATH, 'utf8')
  const escaped = current.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const updatedReadme = readme.replace(new RegExp(`\\| ${escaped}( *)\\|`), `| ${version} |`)
  if (updatedReadme !== readme) {
    writeFileSync(ROOT_README_PATH, updatedReadme)
    execFileSync('bunx', ['prettier', '--write', ROOT_README_PATH], { cwd: ROOT, stdio: 'ignore' })
  } else {
    console.warn('[release] ⚠️  Version not found in the root README table; update it by hand.')
  }

  // ── Commit + annotated tag (`--follow-tags` only pushes annotated tags) ──
  git('add', PKG_PATH, ROOT_README_PATH)
  git('commit', '-m', `[chore] Release ${version}`)
  git('tag', '-a', tag, '-m', tag)

  console.log(`[release] ✅ Committed and tagged ${tag}`)
  console.log('[release] Next: git push --follow-tags, then approve on npm:')
  console.log('            npm stage list envcase')
  console.log('            npm stage approve <stage-id>')
}

if (import.meta.main) main()
