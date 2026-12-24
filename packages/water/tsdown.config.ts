import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: { index: 'src/index.ts', react: 'src/react/index.tsx', physics: 'src/physics.ts', nodes: 'src/nodes.ts' },
  format: 'esm',
  target: 'es2024',
  platform: 'browser',
  dts: { generator: 'tsrs' },
  clean: true,
  deps: { neverBundle: [/^@earthkit\/globe(\/.*)?$/, /^three(\/.*)?$/, 'react'] },
  // Not minified, so the published code reads as it is
  sourcemap: false,
})
