import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: { index: 'src/index.ts', react: 'src/react/index.ts' },
  format: 'esm',
  target: 'es2024',
  platform: 'browser',
  dts: { generator: 'tsrs' },
  clean: true,
  deps: { neverBundle: [/^@earthkit\/(globe|draw)(\/.*)?$/, 'geographiclib-geodesic', /^three(\/.*)?$/, 'react'] },
  // Not minified, so the published code reads as it is
  sourcemap: false,
})
