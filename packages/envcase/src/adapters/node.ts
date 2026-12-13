/**
 * Adapter that reads environment variables from `process.env`.
 * This is the default adapter for Node.js runtimes.
 *
 * @throws {Error} If `process.env` is not available (e.g. browsers or edge
 *                 runtimes without Node compatibility).
 */
export function nodeAdapter(): Record<string, string | undefined> {
  if (typeof process === 'undefined' || process.env == null) {
    throw new Error(
      '[envcase] process.env is not available in this runtime.\n' +
        '  💡 Pass your env explicitly: defineEnv(schema, { source: env }) ' +
        '(e.g. the `env` binding in Cloudflare Workers), or use adapter: "vite" / "deno".'
    )
  }
  return process.env as Record<string, string | undefined>
}
