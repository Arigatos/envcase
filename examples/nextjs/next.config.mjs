// Next.js 14 only reads next.config.js / next.config.mjs (next.config.ts needs Next 15+).
//
// No envcase-specific config is needed: src/env/server.ts and src/env/client.ts
// validate when a page imports them, and `next build` prerenders the pages,
// so a misconfigured environment fails the build before it is deployed.

/** @type {import('next').NextConfig} */
const nextConfig = {}

export default nextConfig
