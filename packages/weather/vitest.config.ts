import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

const source = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url))

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@earthkit\/globe\/react$/, replacement: source('react-three-earth/src/react/index.tsx') },
      { find: /^@earthkit\/globe$/, replacement: source('react-three-earth/src/index.ts') },
      { find: /^@earthkit\/globe\/nodes$/, replacement: source('react-three-earth/src/nodes.ts') },
      { find: /^@earthkit\/globe\/rendering$/, replacement: source('react-three-earth/src/rendering.ts') },
      { find: /^@earthkit\/globe\/plugin$/, replacement: source('react-three-earth/src/plugin.ts') },
      { find: /^@earthkit\/globe\/atmosphere$/, replacement: source('react-three-earth/src/atmosphere/index.ts') },
      { find: /^@earthkit\/globe\/tiles$/, replacement: source('react-three-earth/src/tiles/index.ts') },
      { find: /^@earthkit\/globe\/vector$/, replacement: source('react-three-earth/src/vector/index.ts') },
      { find: /^@earthkit\/globe\/geodesy$/, replacement: source('react-three-earth/src/geodesy.ts') },
      { find: /^@earthkit\/clouds$/, replacement: source('clouds/src/index.ts') },
      { find: /^@earthkit\/water$/, replacement: source('water/src/index.ts') },
      { find: /^@earthkit\/water\/physics$/, replacement: source('water/src/physics.ts') },
      { find: /^@earthkit\/water\/nodes$/, replacement: source('water/src/nodes.ts') },
      { find: /^@earthkit\/postprocessing\/react$/, replacement: source('postprocessing/src/react/index.tsx') },
      { find: /^@earthkit\/postprocessing$/, replacement: source('postprocessing/src/index.ts') },
    ],
  },
  test: { environment: 'happy-dom' },
})
