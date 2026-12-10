import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

const library = (path: string) => fileURLToPath(new URL(`../react-three-earth/src/${path}`, import.meta.url))

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@earthkit\/globe$/, replacement: library('index.ts') }, { find: /^@earthkit\/globe\/nodes$/, replacement: library('nodes.ts') }, { find: /^@earthkit\/globe\/rendering$/, replacement: library('rendering.ts') }, { find: /^@earthkit\/globe\/plugin$/, replacement: library('plugin.ts') }, { find: /^@earthkit\/globe\/atmosphere$/, replacement: library('atmosphere/index.ts') }, { find: /^@earthkit\/globe\/tiles$/, replacement: library('tiles/index.ts') }, { find: /^@earthkit\/globe\/vector$/, replacement: library('vector/index.ts') }, { find: /^@earthkit\/globe\/geodesy$/, replacement: library('geodesy.ts') },
      { find: /^@earthkit\/globe\/react$/, replacement: library('react/index.tsx') },
    ],
  },
  test: { environment: 'happy-dom' },
})
