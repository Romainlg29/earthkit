import { fileURLToPath } from 'node:url'

import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

import { fixtureTiles } from './fixtures/vitePlugin.ts'

const library = (path: string) => fileURLToPath(new URL(`../../packages/react-three-earth/src/${path}`, import.meta.url))
const drawLibrary = (path: string) => fileURLToPath(new URL(`../../packages/draw/src/${path}`, import.meta.url))
const formatsLibrary = (path: string) => fileURLToPath(new URL(`../../packages/formats/src/${path}`, import.meta.url))
const geocoderLibrary = (path: string) => fileURLToPath(new URL(`../../packages/geocoder/src/${path}`, import.meta.url))
const measureLibrary = (path: string) => fileURLToPath(new URL(`../../packages/measure/src/${path}`, import.meta.url))
const compareLibrary = (path: string) => fileURLToPath(new URL(`../../packages/compare/src/${path}`, import.meta.url))
const controlsLibrary = (path: string) => fileURLToPath(new URL(`../../packages/controls/src/${path}`, import.meta.url))
const terrainStyleLibrary = (path: string) => fileURLToPath(new URL(`../../packages/terrain-style/src/${path}`, import.meta.url))
const tracksLibrary = (path: string) => fileURLToPath(new URL(`../../packages/tracks/src/${path}`, import.meta.url))
const dataLayersLibrary = (path: string) => fileURLToPath(new URL(`../../packages/data-layers/src/${path}`, import.meta.url))
const analysisLibrary = (path: string) => fileURLToPath(new URL(`../../packages/analysis/src/${path}`, import.meta.url))
const geotiffLibrary = (path: string) => fileURLToPath(new URL(`../../packages/geotiff/src/${path}`, import.meta.url))
const cloudsLibrary = (path: string) => fileURLToPath(new URL(`../../packages/clouds/src/${path}`, import.meta.url))
const scatterLibrary = (path: string) => fileURLToPath(new URL(`../../packages/scatter/src/${path}`, import.meta.url))
const waterLibrary = (path: string) => fileURLToPath(new URL(`../../packages/water/src/${path}`, import.meta.url))
const physicsLibrary = (path: string) => fileURLToPath(new URL(`../../packages/physics/src/${path}`, import.meta.url))
const boatsLibrary = (path: string) => fileURLToPath(new URL(`../../packages/boats/src/${path}`, import.meta.url))
const postprocessingLibrary = (path: string) => fileURLToPath(new URL(`../../packages/postprocessing/src/${path}`, import.meta.url))
const starsLibrary = (path: string) => fileURLToPath(new URL(`../../packages/stars/src/${path}`, import.meta.url))
const moonLibrary = (path: string) => fileURLToPath(new URL(`../../packages/moon/src/${path}`, import.meta.url))
const weatherLibrary = (path: string) => fileURLToPath(new URL(`../../packages/weather/src/${path}`, import.meta.url))

export default defineConfig({
  // GitHub Pages serves the playground under /<repository>/ (see .github/workflows/pages.yml).
  base: process.env.PLAYGROUND_BASE ?? '/',
  plugins: [react(), tailwindcss(), fixtureTiles()],
  build: {
    rolldownOptions: {
      input: { main: fileURLToPath(new URL('index.html', import.meta.url)), examples: fileURLToPath(new URL('examples.html', import.meta.url)) },
    },
  },
  resolve: {
    // Work on the library source directly, no rebuild needed
    alias: [
      { find: /^@earthkit\/globe\/react$/, replacement: library('react/index.tsx') },
      { find: /^@earthkit\/globe$/, replacement: library('index.ts') },
      { find: /^@earthkit\/globe\/nodes$/, replacement: library('nodes.ts') },
      { find: /^@earthkit\/globe\/rendering$/, replacement: library('rendering.ts') },
      { find: /^@earthkit\/globe\/plugin$/, replacement: library('plugin.ts') },
      { find: /^@earthkit\/globe\/atmosphere$/, replacement: library('atmosphere/index.ts') },
      { find: /^@earthkit\/globe\/tiles$/, replacement: library('tiles/index.ts') },
      { find: /^@earthkit\/globe\/vector$/, replacement: library('vector/index.ts') },
      { find: /^@earthkit\/globe\/geodesy$/, replacement: library('geodesy.ts') },
      { find: /^@earthkit\/globe\/query$/, replacement: library('query/index.ts') },
      { find: /^@earthkit\/draw\/react$/, replacement: drawLibrary('react/index.ts') },
      { find: /^@earthkit\/draw$/, replacement: drawLibrary('index.ts') },
      { find: /^@earthkit\/draw\/geometry$/, replacement: drawLibrary('geometry/index.ts') },
      { find: /^@earthkit\/geocoder\/react$/, replacement: geocoderLibrary('react/index.ts') },
      { find: /^@earthkit\/formats\/geojson$/, replacement: formatsLibrary('geojson.ts') },
      { find: /^@earthkit\/formats\/geojson-table$/, replacement: formatsLibrary('geojson-table.ts') },
      { find: /^@earthkit\/formats\/csv$/, replacement: formatsLibrary('csv.ts') },
      { find: /^@earthkit\/formats\/csv-table$/, replacement: formatsLibrary('csv-table.ts') },
      { find: /^@earthkit\/formats\/gpx$/, replacement: formatsLibrary('gpx.ts') },
      { find: /^@earthkit\/formats\/gpx-table$/, replacement: formatsLibrary('gpx-table.ts') },
      { find: /^@earthkit\/formats\/kml$/, replacement: formatsLibrary('kml.ts') },
      { find: /^@earthkit\/formats\/kml-table$/, replacement: formatsLibrary('kml-table.ts') },
      { find: /^@earthkit\/formats\/flatgeobuf$/, replacement: formatsLibrary('flatgeobuf.ts') },
      { find: /^@earthkit\/formats\/flatgeobuf-table$/, replacement: formatsLibrary('flatgeobuf-table.ts') },
      { find: /^@earthkit\/formats\/shapefile$/, replacement: formatsLibrary('shapefile.ts') },
      { find: /^@earthkit\/formats\/shapefile-table$/, replacement: formatsLibrary('shapefile-table.ts') },
      { find: /^@earthkit\/formats\/geoparquet$/, replacement: formatsLibrary('geoparquet.ts') },
      { find: /^@earthkit\/formats\/geoparquet-table$/, replacement: formatsLibrary('geoparquet-table.ts') },
      { find: /^@earthkit\/geocoder$/, replacement: geocoderLibrary('index.ts') },
      { find: /^@earthkit\/measure\/react$/, replacement: measureLibrary('react/index.ts') },
      { find: /^@earthkit\/measure$/, replacement: measureLibrary('index.ts') },
      { find: /^@earthkit\/compare\/react$/, replacement: compareLibrary('react/index.ts') },
      { find: /^@earthkit\/compare$/, replacement: compareLibrary('index.ts') },
      { find: /^@earthkit\/controls$/, replacement: controlsLibrary('index.ts') },
      { find: /^@earthkit\/terrain-style\/react$/, replacement: terrainStyleLibrary('react/index.ts') },
      { find: /^@earthkit\/terrain-style$/, replacement: terrainStyleLibrary('index.ts') },
      { find: /^@earthkit\/tracks\/react$/, replacement: tracksLibrary('react/index.tsx') },
      { find: /^@earthkit\/tracks$/, replacement: tracksLibrary('index.ts') },
      { find: /^@earthkit\/data-layers\/react$/, replacement: dataLayersLibrary('react/index.tsx') },
      { find: /^@earthkit\/data-layers$/, replacement: dataLayersLibrary('index.ts') },
      { find: /^@earthkit\/analysis\/react$/, replacement: analysisLibrary('react/index.tsx') },
      { find: /^@earthkit\/analysis$/, replacement: analysisLibrary('index.ts') },
      { find: /^@earthkit\/geotiff\/react$/, replacement: geotiffLibrary('react/index.tsx') },
      { find: /^@earthkit\/geotiff$/, replacement: geotiffLibrary('index.ts') },
      { find: /^@earthkit\/clouds\/react$/, replacement: cloudsLibrary('react/index.tsx') },
      { find: /^@earthkit\/clouds$/, replacement: cloudsLibrary('index.ts') },
      { find: /^@earthkit\/scatter\/react$/, replacement: scatterLibrary('react/index.tsx') },
      { find: /^@earthkit\/scatter$/, replacement: scatterLibrary('index.ts') },
      { find: /^@earthkit\/scatter\/placement$/, replacement: scatterLibrary('placement/index.ts') },
      { find: /^@earthkit\/scatter\/grass$/, replacement: scatterLibrary('grass/index.ts') },
      { find: /^@earthkit\/water\/react$/, replacement: waterLibrary('react/index.tsx') },
      { find: /^@earthkit\/water$/, replacement: waterLibrary('index.ts') },
      { find: /^@earthkit\/water\/physics$/, replacement: waterLibrary('physics.ts') },
      { find: /^@earthkit\/water\/nodes$/, replacement: waterLibrary('nodes.ts') },
      { find: /^@earthkit\/physics\/react$/, replacement: physicsLibrary('react/index.tsx') },
      { find: /^@earthkit\/physics\/rapier$/, replacement: physicsLibrary('rapier.ts') },
      { find: /^@earthkit\/physics$/, replacement: physicsLibrary('index.ts') },
      { find: /^@earthkit\/boats\/react$/, replacement: boatsLibrary('react/index.tsx') },
      { find: /^@earthkit\/boats$/, replacement: boatsLibrary('index.ts') },
      { find: /^@earthkit\/boats\/hull$/, replacement: boatsLibrary('hull/index.ts') },
      { find: /^@earthkit\/postprocessing\/react$/, replacement: postprocessingLibrary('react/index.tsx') },
      { find: /^@earthkit\/postprocessing$/, replacement: postprocessingLibrary('index.ts') },
      { find: /^@earthkit\/stars\/react$/, replacement: starsLibrary('react/index.tsx') },
      { find: /^@earthkit\/stars$/, replacement: starsLibrary('index.ts') },
      { find: /^@earthkit\/moon\/react$/, replacement: moonLibrary('react/index.tsx') },
      { find: /^@earthkit\/moon$/, replacement: moonLibrary('index.ts') },
      { find: /^@earthkit\/baked-atmosphere$/, replacement: fileURLToPath(new URL('../../packages/baked-atmosphere/src/index.ts', import.meta.url)) },
      { find: /^@earthkit\/weather\/effects\/react$/, replacement: weatherLibrary('effects/react.tsx') },
      { find: /^@earthkit\/weather\/effects$/, replacement: weatherLibrary('effects/index.ts') },
      { find: /^@earthkit\/weather\/react$/, replacement: weatherLibrary('react/index.ts') },
      { find: /^@earthkit\/weather$/, replacement: weatherLibrary('index.ts') },
    ],
  },
  // The library is aliased to its source, so Vite would only discover these on first load, re-bundle and
  // reload the page ("new dependencies optimized"). Listing them makes startup one pass.
  optimizeDeps: {
    include: [
      'three',
      'three/tsl',
      'three/webgpu',
      '@earthkit/globe > 3d-tiles-renderer',
      '@earthkit/draw > earcut',
      '@earthkit/measure > geographiclib-geodesic',
      '@earthkit/globe > 3d-tiles-renderer/three/plugins',
      // Imported only by the tile split worker, which Vite finds late and reloads the page for.
      '@earthkit/globe > 3d-tiles-renderer/src/three/renderer/math/Ellipsoid.js',
      '@react-three/fiber',
      '@react-three/fiber/extension',
      '@react-three/tsl',
      'react',
      'react-dom/client',
      '@aeronautic/core',
      '@aeronautic/core/react',
      '@aeronautic/afterburner',
      '@aeronautic/afterburner/react',
    ],
  },
  server: { port: 5173 },
})
