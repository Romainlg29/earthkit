import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

const source = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url))

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@earthkit\/globe\/react$/, replacement: source('react-three-earth/src/react/index.tsx') },
      { find: /^@earthkit\/globe$/, replacement: source('react-three-earth/src/index.ts') },
      { find: /^@earthkit\/water\/react$/, replacement: source('water/src/react/index.tsx') },
      { find: /^@earthkit\/water$/, replacement: source('water/src/index.ts') },
    ],
  },
  test: { environment: 'happy-dom' },
})
