import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: { index: 'src/index.ts', react: 'src/react/index.tsx', rapier: 'src/rapier.ts' },
  format: 'esm',
  target: 'es2024',
  platform: 'browser',
  dts: { generator: 'tsrs' },
  clean: true,
  deps: { neverBundle: [/^@earthkit\/globe(\/.*)?$/, /^three(\/.*)?$/, /^@react-three\/fiber$/, 'react'] },
  // Not minified, so the published code reads as it is
  sourcemap: false,
})
