import { defineConfig } from 'tsdown'

const workerFiles = new Map([
  ['geoJson', 'geojson'],
  ['geoJsonTable', 'geojson-table'],
  ['csv', 'csv'],
  ['csvTable', 'csv-table'],
  ['gpx', 'gpx'],
  ['gpxTable', 'gpx-table'],
  ['kml', 'kml'],
  ['kmlTable', 'kml-table'],
  ['flatGeobuf', 'flatgeobuf'],
  ['flatGeobufTable', 'flatgeobuf-table'],
  ['shapefile', 'shapefile'],
  ['shapefileTable', 'shapefile-table'],
  ['geoParquet', 'geoparquet'],
  ['geoParquetTable', 'geoparquet-table'],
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
    gpx: 'src/gpx.ts',
    'gpx-table': 'src/gpx-table.ts',
    'gpx-worker': 'src/gpxWorker.ts',
    'gpx-table-worker': 'src/gpxTableWorker.ts',
    kml: 'src/kml.ts',
    'kml-table': 'src/kml-table.ts',
    'kml-worker': 'src/kmlWorker.ts',
    'kml-table-worker': 'src/kmlTableWorker.ts',
    flatgeobuf: 'src/flatgeobuf.ts',
    'flatgeobuf-table': 'src/flatgeobuf-table.ts',
    'flatgeobuf-worker': 'src/flatGeobufWorker.ts',
    'flatgeobuf-table-worker': 'src/flatGeobufTableWorker.ts',
    shapefile: 'src/shapefile.ts',
    'shapefile-table': 'src/shapefile-table.ts',
    'shapefile-worker': 'src/shapefileWorker.ts',
    'shapefile-table-worker': 'src/shapefileTableWorker.ts',
    geoparquet: 'src/geoparquet.ts',
    'geoparquet-table': 'src/geoparquet-table.ts',
    'geoparquet-worker': 'src/geoParquetWorker.ts',
    'geoparquet-table-worker': 'src/geoParquetTableWorker.ts',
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
