import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: { geojson: 'src/geojson.ts', 'geojson-worker': 'src/geoJsonWorker.ts' },
  format: 'esm',
  platform: 'browser',
  target: 'es2024',
  clean: true,
  dts: { generator: 'tsrs' },
  sourcemap: false,
  plugins: [
    {
      name: 'earthkit-formats:worker-url',
      transform(code: string, id: string) {
        if (!id.endsWith('/geojson.ts')) return null

        return code.replace("new URL('./geoJsonWorker.ts', import.meta.url)", "new URL('./geojson-worker.js', import.meta.url)")
      },
    },
  ],
})
