/**
 * Process entry point for the `envcase` command (the package `bin`).
 * All logic lives in `run.ts`; this file only wires it to `process.argv` and
 * the exit code. It is excluded from unit-test coverage and exercised instead
 * by spawning the built CLI (see tests/cli-bin.test.ts).
 */

import { runCli } from './run.js'

void runCli(process.argv.slice(2)).then((code) => {
  if (code !== 0) process.exit(code)
})
