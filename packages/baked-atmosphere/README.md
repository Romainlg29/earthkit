# @earthkit/baked-atmosphere

[![npm](https://img.shields.io/npm/v/@earthkit/baked-atmosphere/beta?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/baked-atmosphere)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

[Docs](https://romainlg29.github.io/earthkit/docs/baked-atmosphere/) · [Playground](https://romainlg29.github.io/earthkit/playground/) · Beta: APIs can change between releases, so pin an
exact version and keep every `@earthkit/*` package on the same one.

The default atmosphere's lookup textures for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit), baked into
one 3 MB file, so that a first visit downloads them instead of generating them (2 to 3 s on a desktop GPU, longer on a
phone). It lives in its own package to keep `@earthkit/globe` small.

```sh
pnpm add -E @earthkit/baked-atmosphere@beta @earthkit/globe@beta three@0.187.0
```

```tsx no-check
import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'

<EarthProvider>
  <Canvas>
    <Earth>
      <RenderPipeline>
        <Atmosphere initialPrecomputedTextures={bakedAtmosphereTexturesUrl}>
          <AtmosphereStandInSky /> {/* an approximate sky while the file downloads */}
        </Atmosphere>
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

## Agent skill

`use-baked-atmosphere`, in `skills/`: the setup, patterns and common mistakes, for coding agents and people.

## License

MIT
