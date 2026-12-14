import { defineConfig } from 'vitest/config'

// --expose-gc: `expectNoAllocations` collects before it measures.
// `execArgv` reaches the test workers only with the default `forks` pool, so do not switch `pool` to `threads`.
export default defineConfig({ test: { environment: 'node', execArgv: ['--expose-gc'] } })
