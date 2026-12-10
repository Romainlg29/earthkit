---
name: use-baked-atmosphere
description: >
  Use when an earthkit globe with the default atmosphere should show the real sky on a first visit without waiting for
  its lookup textures to generate: serve the baked file from @earthkit/baked-atmosphere through initialPrecomputedTextures,
  resolve its URL with the app's bundler (Vite, webpack, Next.js), and combine it with the stand-in sky and the cache.
metadata:
  purpose: 'Documents @earthkit/baked-atmosphere: bakedAtmosphereTexturesUrl, the atmosphere.bin.gz file, how bundlers resolve it, and when it does not apply.'
  type: framework
  framework: 'react'
  library: '@earthkit/baked-atmosphere'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/baked-atmosphere/src/index.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/Atmosphere.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/atmosphere/AtmosphereTextureFile.ts'
requires:
  - '@earthkit/globe#atmosphere-and-sun'
---

# Use the baked atmosphere

The atmosphere generates its lookup textures on the GPU on a first visit: 2 to 3 s on a desktop, longer on a phone.
`@earthkit/baked-atmosphere` ships them for the default `AtmosphereParameters` as one gzipped file (about 3 MB), which
`initialPrecomputedTextures` downloads and uploads instead.

## Setup

```sh
pnpm add -E @earthkit/baked-atmosphere@alpha @earthkit/globe@alpha three@0.187.0
```

Keep it on the same version as `@earthkit/globe`: the file serves only the precomputation it was baked with.

## Core Patterns

### Pass the file's URL to the atmosphere

```tsx
import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import { Atmosphere, AtmosphereStandInSky } from '@earthkit/globe/react'

export function Sky() {
  // The stand-in sky covers the download; the cache (on by default) skips it on later visits.
  return (
    <Atmosphere initialPrecomputedTextures={bakedAtmosphereTexturesUrl}>
      <AtmosphereStandInSky />
    </Atmosphere>
  ) // inside <RenderPipeline>
}
```

Vanilla: `new Atmosphere({ precomputedTextures: bakedAtmosphereTexturesUrl })`.

### Resolve the file with your bundler

`bakedAtmosphereTexturesUrl` is `new URL('../atmosphere.bin.gz', import.meta.url)`. Webpack 5 (Next.js on webpack) and a
Vite build copy the file and rewrite the URL; with another bundler (Turbopack), check the built app fetches it, or copy
the file. It is a `URL`: pass `bakedAtmosphereTexturesUrl.href` where a string is needed (a prop from a server component). Vite's dev server pre-bundles dependencies and loses the file, so either exclude the
package there or import the file itself:

```ts no-check
// vite.config.ts
export default defineConfig({ optimizeDeps: { exclude: ['@earthkit/baked-atmosphere'] } })
```

```ts no-check
// Or, with Vite, the file as an asset URL:
import bakedAtmosphereUrl from '@earthkit/baked-atmosphere/atmosphere.bin.gz?url'
```

Without a bundler, copy `node_modules/@earthkit/baked-atmosphere/atmosphere.bin.gz` to the public folder and pass its
path (`initialPrecomputedTextures="/atmosphere.bin.gz"`).

## Common Mistakes

- **Other parameters.** The file holds the default `AtmosphereParameters`. With `parameters={...}` (an aerosol type,
  a visibility, other sizes), it does not apply: the atmosphere warns and generates. Export your own file with
  `atmosphere.exportTextures()` instead (see the atmosphere-and-sun skill).
- **Mismatched versions.** A newer `@earthkit/globe` whose precomputation version changed refuses an older file, with a
  warning. Upgrade both packages together.
- **Expecting it on every visit.** The IndexedDB cache is read first: once the textures are cached, the file is not
  downloaded again.

## Completion

- The atmosphere's `loadedFromPrecomputed` is true after the first visit's load (`useAtmosphere(state => state.instance)?.loadedFromPrecomputed`),
  and no warning about the precomputed textures shows in the console.
