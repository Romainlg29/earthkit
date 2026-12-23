import { defineConfig } from 'tsdown'

/** Points `createGeoTiffWorker` at the bundled worker instead of its TypeScript source. */
const workerUrl = {
  name: 'earthkit-geotiff:worker-url',
  transform(code: string, id: string) {
    if (id.endsWith('GeoTiffSource.ts')) {
      return code.replace("new URL('./geoTiffWorker.ts', import.meta.url)", "new URL('./geotiff-worker.js', import.meta.url)")
    }

    return null
  },
}

export default defineConfig({
  entry: { index: 'src/index.ts', react: 'src/react/index.tsx', 'geotiff-worker': 'src/geoTiffWorker.ts' },
  format: 'esm',
  target: 'es2024',
  platform: 'browser',
  dts: { generator: 'tsrs' },
  clean: true,
  deps: { neverBundle: [/^@earthkit\/globe(\/.*)?$/, /^three(\/.*)?$/, 'react'] },
  plugins: [workerUrl],
  // Not minified, so the published code reads as it is
  sourcemap: false,
})
