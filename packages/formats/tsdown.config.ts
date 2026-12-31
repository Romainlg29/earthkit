import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: {
    geojson: 'src/geojson.ts',
    'geojson-table': 'src/geojson-table.ts',
    'geojson-worker': 'src/geoJsonWorker.ts',
    'geojson-table-worker': 'src/geoJsonTableWorker.ts',
  },
  format: 'esm',
  platform: 'browser',
  target: 'es2024',
  clean: true,
  dts: { generator: 'tsrs' },
  deps: { neverBundle: [/^@earthkit\/globe(\/.*)?$/] },
  sourcemap: false,
  plugins: [
    {
      name: 'earthkit-formats:worker-url',
      transform(code: string) {
        return code
          .replace("new URL('./geoJsonWorker.ts', import.meta.url)", "new URL('./geojson-worker.js', import.meta.url)")
          .replace("new URL('./geoJsonTableWorker.ts', import.meta.url)", "new URL('./geojson-table-worker.js', import.meta.url)")
      },
    },
  ],
})
