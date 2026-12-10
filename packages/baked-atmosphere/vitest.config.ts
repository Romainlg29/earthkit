import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: [{ find: /^@earthkit\/globe$/, replacement: fileURLToPath(new URL('../react-three-earth/src/index.ts', import.meta.url)) }, { find: /^@earthkit\/globe\/nodes$/, replacement: fileURLToPath(new URL('../react-three-earth/src/nodes.ts', import.meta.url)) }, { find: /^@earthkit\/globe\/rendering$/, replacement: fileURLToPath(new URL('../react-three-earth/src/rendering.ts', import.meta.url)) }, { find: /^@earthkit\/globe\/plugin$/, replacement: fileURLToPath(new URL('../react-three-earth/src/plugin.ts', import.meta.url)) }, { find: /^@earthkit\/globe\/atmosphere$/, replacement: fileURLToPath(new URL('../react-three-earth/src/atmosphere/index.ts', import.meta.url)) }, { find: /^@earthkit\/globe\/tiles$/, replacement: fileURLToPath(new URL('../react-three-earth/src/tiles/index.ts', import.meta.url)) }, { find: /^@earthkit\/globe\/vector$/, replacement: fileURLToPath(new URL('../react-three-earth/src/vector/index.ts', import.meta.url)) }, { find: /^@earthkit\/globe\/geodesy$/, replacement: fileURLToPath(new URL('../react-three-earth/src/geodesy.ts', import.meta.url)) }],
  },
})
