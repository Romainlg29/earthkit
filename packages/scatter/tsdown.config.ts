import { defineConfig } from 'tsdown'

/** Points `createScatterWorker` at the bundled worker instead of its TypeScript source. */
const workerUrl = {
  name: 'earthkit-scatter:worker-url',
  transform(code: string, id: string) {
    if (id.endsWith('Scatter.ts')) return code.replace("new URL('./scatterWorker.ts', import.meta.url)", "new URL('./scatter-worker.js', import.meta.url)")

    return null
  },
}

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    react: 'src/react/index.tsx',
    placement: 'src/placement/index.ts',
    grass: 'src/grass/index.ts',
    'scatter-worker': 'src/scatterWorker.ts',
  },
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
