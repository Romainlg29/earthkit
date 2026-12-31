import { defineConfig } from 'tsdown'

const workerFiles = new Map([
  ['geoJson', 'geojson'],
  ['geoJsonTable', 'geojson-table'],
  ['csv', 'csv'],
  ['csvTable', 'csv-table'],
])

export default defineConfig({
  entry: {
    geojson: 'src/geojson.ts',
    'geojson-table': 'src/geojson-table.ts',
    'geojson-worker': 'src/geoJsonWorker.ts',
    'geojson-table-worker': 'src/geoJsonTableWorker.ts',
    csv: 'src/csv.ts',
    'csv-table': 'src/csv-table.ts',
    'csv-worker': 'src/csvWorker.ts',
    'csv-table-worker': 'src/csvTableWorker.ts',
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
        // `new URL('./geoJsonTableWorker.ts', …)` must name the built file, `geojson-table-worker.js`
        return code.replaceAll(
          /new URL\('\.\/(\w+)Worker\.ts', import\.meta\.url\)/g,
          (_match, name: string) => `new URL('./${workerFiles.get(name)!}-worker.js', import.meta.url)`,
        )
      },
    },
  ],
})
