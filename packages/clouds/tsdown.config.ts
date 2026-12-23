import { defineConfig } from 'tsdown'

/** Points `createCloudNoiseWorker` at the bundled worker instead of its TypeScript source. */
const workerUrl = {
  name: 'earthkit-clouds:worker-url',
  transform(code: string, id: string) {
    if (id.endsWith('noise.ts')) return code.replace("new URL('./noiseWorker.ts', import.meta.url)", "new URL('./noise-worker.js', import.meta.url)")

    return null
  },
}

export default defineConfig({
  entry: { index: 'src/index.ts', react: 'src/react/index.tsx', 'noise-worker': 'src/noiseWorker.ts' },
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
