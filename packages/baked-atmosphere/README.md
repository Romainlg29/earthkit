# @earthkit/baked-atmosphere

[![npm](https://img.shields.io/npm/v/@earthkit/baked-atmosphere/alpha?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/baked-atmosphere)
![status: alpha](https://img.shields.io/badge/status-alpha-orange)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

> **Alpha:** APIs, defaults and behaviour may change between `0.1.0-alpha.*` releases without a deprecation period.
> Pin an exact version and read the [release notes](https://github.com/Romainlg29/earthkit/releases) before upgrading. [Docs](https://romainlg29.github.io/earthkit/) · [Playground](https://romainlg29.github.io/earthkit/playground/) ·
> [Report an issue](https://github.com/Romainlg29/earthkit/issues)

The default atmosphere's lookup textures for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit), baked into
one 3 MB file, so that a first visit downloads them instead of generating them (2 to 3 s on a desktop GPU, longer on a
phone). It lives in its own package to keep `@earthkit/globe` small.

```sh
pnpm add -E @earthkit/baked-atmosphere@alpha @earthkit/globe@alpha three@0.187.0
```

```tsx no-check
import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'

<EarthProvider>
  <Canvas>
    <Earth>
      <RenderPipeline>
        <Atmosphere initialPrecomputedTextures={bakedAtmosphereTexturesUrl} />
      </RenderPipeline>
    </Earth>
  </Canvas>
</EarthProvider>
```

- The URL is resolved by your bundler (`new URL(..., import.meta.url)`): webpack 5 (Next.js on webpack) and Vite in a
  build; with another bundler (Turbopack), check that the built app fetches it, or copy the file. Under
  Vite's dev server, add the package to `optimizeDeps.exclude`, or import the file directly:
  `import url from '@earthkit/baked-atmosphere/atmosphere.bin.gz?url'`. You can also copy `atmosphere.bin.gz` to your
  public folder and pass its path.
- Nothing is fetched until `<Atmosphere>` needs the textures, and only when the IndexedDB cache does not hold them.
- It serves only the default `AtmosphereParameters` and the `@earthkit/globe` version it was baked with: keep the two
  packages on the same version. For other parameters, export your own file with `atmosphere.exportTextures()`.
