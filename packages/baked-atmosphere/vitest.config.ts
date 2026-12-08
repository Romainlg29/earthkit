import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: [{ find: /^@earthkit\/globe$/, replacement: fileURLToPath(new URL('../react-three-earth/src/index.ts', import.meta.url)) }],
  },
})
