# envcase

[![CI](https://github.com/Arigatos/envcase/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Arigatos/envcase/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/envcase.svg)](https://www.npmjs.com/package/envcase)

Validate environment variables with Zod and get them back as a typed object.

Everything in `process.env` is a `string | undefined`. envcase checks your variables against a Zod schema when your app starts, converts them to the types you declared, and throws one readable error listing every missing or invalid variable.

```ts
// Without envcase
const port = process.env.PORT           // string | undefined
const retries = process.env.MAX_RETRIES // "3", not 3
retries + 1                             // "31"
```

```ts
// With envcase
import { defineEnv } from 'envcase'
import { z } from 'zod'

export const env = defineEnv({
  PORT:        z.coerce.number().default(3000),
  MAX_RETRIES: z.coerce.number().int().min(0),
  NODE_ENV:    z.enum(['development', 'staging', 'production']),
})

env.PORT        // number
env.MAX_RETRIES // number
env.NODE_ENV    // "development" | "staging" | "production"
env.TYPO        // TypeScript error
```

## Install

```bash
npm install envcase zod
```

Zod is a peer dependency, so you choose the version. Supported: Zod 3.23+ and 4.x.

Requires Node.js 22 or newer. envcase also works with Vite and Deno, and in edge runtimes when you pass the environment yourself (see [Adapters](#adapters)).

## Usage

Define your variables once, in their own file, and import `env` instead of reading `process.env`:

```ts
// src/env.ts
import { defineEnv } from 'envcase'
import { z } from 'zod'

export const schema = {
  DATABASE_URL: z.string().url(),
  PORT:         z.coerce.number().default(3000),
  NODE_ENV:     z.enum(['development', 'staging', 'production']),
  SENTRY_DSN:   z.string().url().optional(),
  ENABLE_CACHE: z.coerce.boolean().default(false),
}

export const env = defineEnv(schema)
```

```ts
// src/server.ts
import { env } from './env'

app.listen(env.PORT)
```

Exporting `schema` as well as `env` lets the [CLI](#cli) read your schema.

## API

### `defineEnv(schema, options?)`

Validates the environment against `schema` and returns a frozen object typed from it. If anything fails, it throws an `EnvCaseError` that lists every problem at once.

`schema` is a plain object of Zod validators, keyed by variable name.

| Option                   | Type                                     | Default     | Description                                                                         |
| ------------------------ | ---------------------------------------- | ----------- | ----------------------------------------------------------------------------------- |
| `adapter`                | `'node' \| 'vite' \| 'deno' \| 'custom'` | auto-detect | Where to read variables from                                                        |
| `source`                 | `Record<string, string \| undefined>`    |             | Read from this object instead. Required with `adapter: 'custom'`                    |
| `prefix`                 | `string`                                 |             | Read each key as `prefix + key`, e.g. `'VITE_'` reads `VITE_API_URL` into `API_URL` |
| `onError`                | `'throw' \| 'warn' \| 'silent'`          | `'throw'`   | What to do when validation fails                                                    |
| `emptyStringAsUndefined` | `boolean`                                | `true`      | Treat `KEY=` (an empty value) as missing                                            |

With `onError: 'warn'` or `'silent'`, invalid fields are left out of the result, so it is typed as `Partial<...>`. Keep the default unless you have a reason not to: an app that starts with a broken config usually fails later in a harder-to-debug way.

To name the type of your env, use `InferEnv`:

```ts
import type { InferEnv } from 'envcase'

type Env = InferEnv<typeof schema> // { DATABASE_URL: string; PORT: number; ... }
```

### Booleans and empty values

Zod's `z.coerce.boolean()` uses JavaScript's `Boolean()`, which turns any non-empty string into `true`, including `"false"`. envcase reads boolean fields itself:

- `true`, `1`, `yes`, `on` → `true`
- `false`, `0`, `no`, `off` → `false`
- anything else is a validation error

Matching is case-insensitive.

Empty values count as missing, so `PORT=` falls back to the default instead of becoming `0`, and a required `DATABASE_URL=` is reported as missing. Set `emptyStringAsUndefined: false` to keep empty strings.

## Adapters

Without an `adapter` option, envcase checks for Deno (`Deno.env`), then Vite (`import.meta.env`), and otherwise reads `process.env`.

**Node.js.** The default. `{ adapter: 'node' }` makes it explicit.

**Vite.** By default, Vite only exposes variables that start with `VITE_`. Use `prefix` so your code uses the short names:

```ts
// .env: VITE_API_URL=https://api.example.com
export const env = defineEnv(
  { API_URL: z.string().url() },
  { adapter: 'vite', prefix: 'VITE_' }
)

env.API_URL
```

**Deno.** `{ adapter: 'deno' }` reads `Deno.env`.

**Anything else.** Pass the variables yourself with `source`. This is how you use envcase in Cloudflare Workers (pass the `env` binding), in tests, or with any other config source:

```ts
export const env = defineEnv(schema, { source: workerEnv })
```

The adapters are also exported from `envcase/adapters` (`nodeAdapter`, `viteAdapter`, `denoAdapter`). `viteAdapter` and `denoAdapter` accept an object to return instead of the real environment, which is useful in tests.

## Errors

Missing variables:

```
[envcase] Environment validation failed:

  ❌ DATABASE_URL   → Required but missing
  ❌ NODE_ENV       → Required but missing

  💡 Add these to your .env file:

     DATABASE_URL=
     NODE_ENV=development|staging|production

  Run `npx envcase generate` to auto-create a .env.example
```

Invalid values:

```
[envcase] Environment validation failed:

  ❌ PORT           → Expected number, got "not-a-number"
  ❌ NODE_ENV       → Expected "development" | "staging" | "production", got "prod"

  💡 Check your .env file and fix the values above.
```

To handle the error yourself, catch `EnvCaseError`. Its `fields` property lists each problem as `{ key, message, kind, envHint }`, where `kind` is `'missing'` or `'invalid'`:

```ts
import { defineEnv, EnvCaseError } from 'envcase'

try {
  defineEnv(schema)
} catch (err) {
  if (err instanceof EnvCaseError) {
    for (const field of err.fields) console.log(field.key, field.kind)
  }
}
```

## CLI

The CLI reads the `schema` export from `src/env.ts` by default (change it with `--schema`). Every command exits with code 1 on failure, so you can use them in CI. Unknown options and missing option values are errors, so a typo like `--schem` fails instead of falling back to the default.

If your `defineEnv` call uses `prefix`, pass the same value with `--prefix` to `generate` and `check`.

### `envcase generate`

Writes a `.env.example` from your schema:

```bash
npx envcase generate [--schema src/env.ts] [--output .env.example] [--prefix VITE_]
```

```
DATABASE_URL=  # string (url) — required
PORT=3000  # number — default: 3000
NODE_ENV=  # "development" | "staging" | "production" — required
SENTRY_DSN=  # string (url) — optional
ENABLE_CACHE=false  # boolean — default: false
```

Defaults that would read back differently unquoted (surrounding spaces, a leading `#`, or ` #`) are written in quotes, so you can copy the file to `.env` as it is.

### `envcase check`

Validates a `.env` file against your schema without starting the app:

```bash
npx envcase check [--schema src/env.ts] [--env .env] [--prefix VITE_]
```

```
[envcase] ❌ Validation failed:
  NODE_ENV → Expected "development" | "staging" | "production", got "prod"

  💡 Fix the values above in your .env file, then run `npx envcase check` again.
```

If the file given with `--env` doesn't exist, the command fails. If there is no `.env` at the default path, it prints a warning and checks an empty environment, where only defaults apply.

### `envcase diff`

Lists the variables in `.env.example` that are missing from `.env`:

```bash
npx envcase diff [--example .env.example] [--env .env]
```

```
[envcase] ⚠️  Your .env is missing 2 variables from .env.example:

  + SENTRY_DSN  (optional)
  + ENABLE_CACHE  (has default: false)

  Run `npx envcase check` to validate current values.
```

It exits with code 1 only when a required variable is missing, and fails if `.env.example` doesn't exist.

### Schema files

TypeScript schema files load natively on Node 22.18 and newer. On older versions, install [`jiti`](https://github.com/unjs/jiti) as a dev dependency (envcase uses it automatically) or point `--schema` at a `.js` file.

While the CLI loads your schema file, `defineEnv` doesn't throw, so the file can call `defineEnv(schema)` at the top level as usual.

The `.env` parser supports `export KEY=value`, single and double quotes, and inline comments after ` #`.

## Examples

Each example in the repository is a small working app:

| Example                                                | Setup                                                    |
| ------------------------------------------------------ | -------------------------------------------------------- |
| [`examples/node-express`](../../examples/node-express) | Express, `process.env`                                   |
| [`examples/vanilla-js`](../../examples/vanilla-js)     | Plain JavaScript, `node --env-file=.env`                 |
| [`examples/vite-react`](../../examples/vite-react)     | Vite + React, `prefix: 'VITE_'`                          |
| [`examples/vue`](../../examples/vue)                   | Vite + Vue 3, `prefix: 'VITE_'`                          |
| [`examples/svelte`](../../examples/svelte)             | Vite + Svelte, `prefix: 'VITE_'`                         |
| [`examples/nextjs`](../../examples/nextjs)             | Next.js App Router, separate server and client variables |

### Next.js

Next.js only inlines literal `process.env.NEXT_PUBLIC_*` references into the browser bundle, so the client env lists each public variable in `source`:

```ts
// src/env/server.ts (server only)
export const serverEnv = defineEnv({
  DATABASE_URL: z.string().url(),
  API_SECRET:   z.string().min(32),
})

// src/env/client.ts (safe in the browser)
export const clientEnv = defineEnv(
  { APP_URL: z.string().url() },
  {
    prefix: 'NEXT_PUBLIC_',
    source: { NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL },
  }
)
```

## License

MIT
