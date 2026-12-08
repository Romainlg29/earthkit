import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: 'esm',
  platform: 'browser',
  dts: true,
  clean: true,
  external: [/^@earthkit\/globe(\/.*)?$/, /^three(\/.*)?$/],
  sourcemap: false,
})
