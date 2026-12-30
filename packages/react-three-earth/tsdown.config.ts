import { defineConfig } from 'tsdown'

/** Points `createVectorTileWorker`, `createRasterDemWorker`, `createSplatWorker`, `createTileSplitWorker` and `createShapeTableWorker` at the bundled workers instead of their TypeScript sources. */
const workerUrl = {
  name: 'react-three-earth:vector-worker-url',
  transform(code: string, id: string) {
    if (id.endsWith('MapStyleBackend.ts')) {
      return code.replace("new URL('./worker/vectorTileWorker.ts', import.meta.url)", "new URL('./vector-worker.js', import.meta.url)")
    }

    if (id.endsWith('DemMeshBuilder.ts')) {
      return code.replace("new URL('./rasterDemWorker.ts', import.meta.url)", "new URL('./terrain-worker.js', import.meta.url)")
    }

    if (id.endsWith('ImagerySplitter.ts')) {
      return code.replace("new URL('./tileSplitWorker.ts', import.meta.url)", "new URL('./split-worker.js', import.meta.url)")
    }

    if (id.endsWith('SplatDecoder.ts')) {
      return code.replace("new URL('./splatWorker.ts', import.meta.url)", "new URL('./splat-worker.js', import.meta.url)")
    }

    if (id.endsWith('buildShapeTable.ts')) {
      return code.replace("new URL('./shapeTableWorker.ts', import.meta.url)", "new URL('./shape-table-worker.js', import.meta.url)")
    }

    return null
  },
}

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    react: 'src/react/index.tsx',
    nodes: 'src/nodes.ts',
    rendering: 'src/rendering.ts',
    plugin: 'src/plugin.ts',
    atmosphere: 'src/atmosphere/index.ts',
    tiles: 'src/tiles/index.ts',
    vector: 'src/vector/index.ts',
    geodesy: 'src/geodesy.ts',
    query: 'src/query/index.ts',
    'vector-worker': 'src/vector/worker/vectorTileWorker.ts',
    'plugin-worker': 'src/plugins/pluginWorker.ts',
    'terrain-worker': 'src/tiles/dem/rasterDemWorker.ts',
    'splat-worker': 'src/core/tileset/splatWorker.ts',
    'split-worker': 'src/tiles/imagery/tileSplitWorker.ts',
    'shape-table-worker': 'src/vector/shapes/shapeTableWorker.ts',
  },
  format: 'esm',
  target: 'es2024',
  platform: 'browser',
  dts: { generator: 'tsrs' },
  clean: true,
  plugins: [workerUrl],
  // Not minified, so the published code reads as it is (agents and humans read node_modules)
  sourcemap: false,
})
