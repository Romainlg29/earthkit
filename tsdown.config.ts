import { existsSync, readdirSync } from 'node:fs'

import { defineConfig } from 'tsdown'

// tsdown skips such a package without a word
const unconfigured = readdirSync('packages').filter(
  folder => existsSync(`packages/${folder}/package.json`) && !existsSync(`packages/${folder}/tsdown.config.ts`),
)

if (unconfigured.length > 0) throw new Error(`Add a tsdown.config.ts to packages/${unconfigured.join(', packages/')}: \`pnpm build\` needs one.`)

// `pnpm build`: every package in one process, twice as fast as one process each. What to build is in each package's own config.
export default defineConfig({ workspace: 'packages/*' })
