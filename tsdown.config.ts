import { defineConfig } from 'tsdown'

// `pnpm build`: every package in one process, twice as fast as one process each. What to build is in each package's own config.
export default defineConfig({ workspace: 'packages/*' })
