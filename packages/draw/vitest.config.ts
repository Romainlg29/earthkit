import { defineConfig } from 'vitest/config'

import { earthkitAliases } from '../vitest.aliases.ts'

// --expose-gc: `expectNoAllocations` collects before it measures. `execArgv` reaches the test workers only with the
// default `forks` pool, so do not switch `pool` to `threads` or `vmThreads`.
export default defineConfig({
  resolve: { alias: earthkitAliases() },
  test: { environment: 'node', execArgv: ['--expose-gc'] },
})
