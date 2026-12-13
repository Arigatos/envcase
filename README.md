# envcase

[![CI](https://github.com/Arigatos/envcase/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Arigatos/envcase/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/envcase.svg)](https://www.npmjs.com/package/envcase)

> Type-safe, framework-agnostic environment variable validation with Zod.

This monorepo contains the `envcase` package and its example apps.

## Package

| Package                         | Version | Description                     |
| ------------------------------- | ------- | ------------------------------- |
| [`envcase`](./packages/envcase) | 0.4.0   | Core library — published to npm |

Full documentation and API reference: [packages/envcase/README.md](./packages/envcase/README.md)

## Examples

| Example                                   | Adapter                        | Notes                               |
| ----------------------------------------- | ------------------------------ | ----------------------------------- |
| [`node-express`](./examples/node-express) | `node`                         | Express app                         |
| [`vite-react`](./examples/vite-react)     | `vite` + `VITE_` prefix        | React SPA                           |
| [`vue`](./examples/vue)                   | `vite` + `VITE_` prefix        | Vue 3 SPA                           |
| [`svelte`](./examples/svelte)             | `vite` + `VITE_` prefix        | Svelte SPA                          |
| [`nextjs`](./examples/nextjs)             | `node` + `NEXT_PUBLIC_` prefix | App Router, split server/client env |
| [`vanilla-js`](./examples/vanilla-js)     | `node`                         | Plain JS, no bundler                |

## Requirements

- **Node.js 22+** (CI runs on Node 22, 24 and 26). The library also works with Vite, Deno and edge runtimes.
- **[Bun](https://bun.sh) 1.4.2** to work on this repository (package manager and script runner).

## Contributing

```bash
bun install              # install all dependencies (workspaces)
bun run build            # build the envcase package (tsdown → packages/envcase/dist)
bun run test             # run all tests (vitest)
bun run test:coverage    # tests + coverage report; fails below 100% on packages/*/src
bun run lint             # lint the envcase package (eslint)
bun run typecheck        # type-check the envcase package (tsc)
bun run format           # format everything with Prettier (CI runs format:check)
```

> Use `bun run test`, not `bun test`: `bun test` starts Bun's built-in test runner instead of vitest.

CI (`.github/workflows/ci.yml`) runs typecheck, lint, build and tests on Node 22, 24 and 26 for every push to `main` and every pull request. The Node 22 entry also runs `format:check` and `test:coverage`, so unformatted code or a coverage drop fails the build.

## Releasing

Releases are cut from `main` with the release script:

```bash
bun run release patch            # 0.3.2 → 0.3.3
bun run release minor            # 0.3.2 → 0.4.0
bun run release major            # 0.3.2 → 1.0.0
bun run release 1.0.0-beta.1     # explicit version
bun run release patch --dry-run  # show what would happen, change nothing
```

The script checks that you are on `main` with a clean working tree, runs typecheck, lint, build and tests, bumps the version in `packages/envcase/package.json` (and the version column above), commits `[chore] Release X` and creates an annotated tag `vX`.

Then:

1. **Push the commit and tag:** `git push --follow-tags`
2. **CI stages the release.** The tag triggers the Release workflow (`.github/workflows/release.yml`), which runs the checks again and stages the version on npm through Trusted Publishing (with provenance). Nothing is live yet.
3. **Approve on npm** (needs 2FA):

   ```bash
   npm stage list envcase
   npm stage approve <stage-id>
   ```

   You can also approve on npmjs.com → envcase → Staged Packages. If approval returns `409`, npm's automated review hasn't finished yet: retry after a few minutes.

4. **Publish the GitHub Release.** The workflow creates a draft release with generated notes; publish it once the npm version is live.

Pre-release versions (anything with a `-`, e.g. `1.0.0-beta.1`) are published to the `next` dist-tag instead of `latest`, and their GitHub Release is marked as a pre-release.

## License

MIT
