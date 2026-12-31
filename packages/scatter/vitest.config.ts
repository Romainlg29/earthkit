import { defineConfig } from 'vitest/config'

import { earthkitAliases } from '../vitest.aliases.ts'

export default defineConfig({
  resolve: { alias: earthkitAliases() },
  test: { environment: 'node', execArgv: ['--expose-gc'] },
})
