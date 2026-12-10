import { defineConfig } from 'vitest/config'

// --expose-gc: `expectNoAllocations` collects before it measures.
export default defineConfig({ test: { environment: 'node', execArgv: ['--expose-gc'] } })
