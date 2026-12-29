---
name: show-stars
description: >
  Use when an earthkit globe needs the real night sky: the actual stars (Orion, the Plough, the Southern Cross) at their
  true places for the map's date and the viewer's place, with their real brightness and colours, turning with the Earth,
  dimmed near the horizon and gone by day; a planetarium-like view from the ground; star positions to put a label or a
  marker on a star; a catalogue of the app's own; or a believable made-up starry sky without any catalogue.
metadata:
  purpose: 'Documents @earthkit/stars: the Stars plugin and <Stars>, building a catalogue file (earthkit-stars-catalogue, loadStarCatalogue, useStarCatalogue), StarCatalogue, createRandomStarCatalogue, the astrometry functions and what limits the accuracy.'
  type: framework
  framework: 'react'
  library: '@earthkit/stars'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/stars/src/Stars.ts'
  - 'Romainlg29/earthkit:packages/stars/src/StarCatalogue.ts'
  - 'Romainlg29/earthkit:packages/stars/src/astrometry.ts'
  - 'Romainlg29/earthkit:packages/stars/src/starColor.ts'
  - 'Romainlg29/earthkit:packages/stars/src/randomStars.ts'
  - 'Romainlg29/earthkit:packages/stars/scripts/build-catalogue.mjs'
  - 'Romainlg29/earthkit:packages/stars/src/react/index.tsx'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/atmosphere/NightSky.ts'
requires:
  - '@earthkit/globe#atmosphere-and-sun'
---

# The real stars

Read `@earthkit/globe#atmosphere-and-sun` (the atmosphere, its night sky and `<AtmosphereStars>`) first.

The atmosphere draws procedural stars by default: the right number and spread of magnitudes, but no real sky.
`@earthkit/stars` replaces them with a catalogue's stars, each at its apparent place for `earth.date`:

- proper motion to the date, then annual aberration, IAU 2006 precession, IAU 2000B nutation and the Earth rotation
  angle: within 0.1″ of ERFA (SOFA), which the tests check;
- refraction near the horizon and the air's extinction, from the atmosphere, as for the sun and the Moon;
- brightness from the V magnitude, drawn as a dark-adapted eye sees it, and colour from B − V (a blackbody of the star's
  temperature, relative to the sun's);
- a Gaussian about a pixel wide, whatever the zoom, so a star neither vanishes nor blurs.

The package ships no star data. The common catalogues are non-commercial (Hipparcos, Tycho-2 and Gaia are CC BY-NC 3.0
IGO) or restrict changed copies (the Yale Bright Star Catalogue), so the app picks the stars it may use: a file it builds,
its own list (`StarCatalogue.fromStars`), or a made-up sky (`createRandomStarCatalogue`).

## Setup

```sh
pnpm add -E @earthkit/stars @earthkit/globe three@0.187.0
```

For the real sky, build a file from the Yale Bright Star Catalogue, 5th edition (CDS V/50 `catalog.gz`, obtained under
its own terms): 9 096 stars, every star to magnitude 6.5 (the naked eye's limit), 170 kB gzipped. Serve it with the app.
The library fetches nothing: `useStarCatalogue` or `loadStarCatalogue` downloads the URL the app passes.

```sh no-check
npx earthkit-stars-catalogue catalog.gz public/stars.bin.gz
```

```tsx
import { Canvas } from '@react-three/fiber'
import { Atmosphere, AtmosphereStars, Earth, EarthProvider, RenderPipeline } from '@earthkit/globe/react'
import { Stars, useStarCatalogue } from '@earthkit/stars/react'

export const NightSkyMap = () => {
  const catalogue = useStarCatalogue('/stars.bin.gz')

  return (
    <EarthProvider date={new Date('2026-12-29T22:00:00Z')}>
      <Canvas>
        <Earth>
          <RenderPipeline>
            <Atmosphere>
              <AtmosphereStars />
            </Atmosphere>
            <Stars catalogue={catalogue} />
          </RenderPipeline>
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

## Core Patterns

### Brightness and the faintest star

`<AtmosphereStars starIntensity>` sets how bright the stars are drawn (1 as a dark-adapted eye sees them), for the
catalogue's stars as for the procedural ones. `faintestMagnitude` hides the fainter stars: 6.5 is a dark site, about 4
a suburb, 2 a city centre. Both are uniforms: change them every frame if you like.

```tsx
import { Stars } from '@earthkit/stars/react'
import type { StarCatalogue } from '@earthkit/stars'

export const CitySky = ({ catalogue }: { catalogue: StarCatalogue | null }) => <Stars catalogue={catalogue} faintestMagnitude={3.5} />
```

### Arcsecond accuracy

The Earth's rotation follows UT1, which drifts from UTC by up to 0.9 s: 13.5″ of sky. Pass the current UT1 − UTC from
IERS Bulletin A as `ut1MinusUtcSeconds` when that matters (a telescope's field of view, a comparison with photographs).
Left out: polar motion (under 0.5″), the stars' parallax (under 0.8″) and the sun's light deflection (milliarcseconds
away from the sun). The model is within 0.1″ of ERFA; the Bright Star Catalogue's positions are good to about 1″ (the catalogue's
rounding), from about 1900 to 2100: the lookup grid is binned at the catalogue's epoch, and past 102 years its fastest
star (HR 4550, 7″ a year) slips out of its cells. For another century, build a catalogue at a nearer epoch (`fromStars(stars, epoch)`).

### Vanilla

```ts
import type { Earth } from '@earthkit/globe'
import { loadStarCatalogue, Stars } from '@earthkit/stars'

declare const earth: Earth

const stars = new Stars({ catalogue: await loadStarCatalogue('/stars.bin.gz'), faintestMagnitude: 6, ut1MinusUtcSeconds: 0.05 })

earth.addPlugin(stars)
// Later: earth.removePlugin(stars) puts the procedural stars back; stars.dispose() frees its textures.
```

### A label on a star

`getApparentDirection` gives a star's direction (ECEF, before refraction) as of the last frame. `findNumber` looks a star
up by its Harvard Revised number in a Bright Star Catalogue file (Sirius is HR 2491, Polaris HR 424, Vega HR 7001).

```ts
import type { Stars } from '@earthkit/stars'
import { Vector3, type Camera } from 'three'

declare const stars: Stars
declare const camera: Camera

const sirius = stars.getApparentDirection(stars.catalogue.findNumber(2491), new Vector3())
// A point far along it, to project to the screen.
const onScreen = camera.position.clone().addScaledVector(sirius, 1e6).project(camera)
```

### A catalogue of the app's own

`StarCatalogue.fromStars` takes stars in the ICRS at an epoch (J2000.0 by default); `serialize` writes the file format
`loadStarCatalogue` reads. `earthkit-stars-catalogue` (the package's `scripts/build-catalogue.mjs`) builds a file from the
Bright Star Catalogue's source (CDS V/50).

```ts
import { StarCatalogue } from '@earthkit/stars'

const beacons = StarCatalogue.fromStars([
  { rightAscensionDegrees: 101.287, declinationDegrees: -16.716, magnitude: -1.46, colorIndex: 0 },
  { rightAscensionDegrees: 88.793, declinationDegrees: 7.407, magnitude: 0.5, colorIndex: 1.85 },
])
```

### A made-up sky

`createRandomStarCatalogue` makes a believable sky without any catalogue or download: as many stars per magnitude as the
real sky (about 9 000 to magnitude 6.5), thicker along a Milky Way, in the real mix of blue-white and orange colours. It
is seeded, so a seed always makes the same sky; none of its stars is a real one.

```tsx
import { createRandomStarCatalogue } from '@earthkit/stars'
import { Stars } from '@earthkit/stars/react'

const sky = createRandomStarCatalogue({ seed: 7, faintestMagnitude: 6.5, milkyWayConcentration: 2 })

export const MadeUpStars = () => <Stars catalogue={sky} />
```

Make it once, outside render (as here, or in a `useMemo` keyed on its options): each call builds a new catalogue, and a
new catalogue makes a new plugin.

### The astrometry on its own

The functions behind the plugin are exported for the app's own use: `getCelestialToTerrestrialMatrix` (GCRS to ECEF),
`getPrecessionNutationMatrix`, `getNutation`, `getEarthRotationAngle`, `getEarthVelocity` and `applyAberration`.

```ts
import { applyAberration, getCelestialToTerrestrialMatrix, getEarthVelocity } from '@earthkit/stars'
import { Matrix3, Vector3 } from 'three'

const date = new Date()
const polaris = new Vector3(0.0105, 0.0101, 0.9999).normalize()

applyAberration(polaris, getEarthVelocity(date, new Vector3())).applyMatrix3(getCelestialToTerrestrialMatrix(date, new Matrix3()))
```

## Common Mistakes

- **No stars at all**: `<AtmosphereStars>` is not mounted (the atmosphere draws its stars at intensity 0 until it is), or
  it is day. The stars fade out as the sky behind them brightens, exactly as they do outside.
- **Stars appear a moment after the rest**: the catalogue downloads, then the sky's shader builds again in the
  background with the stars in it; the procedural stars show until then. Start `useStarCatalogue` early (in the
  component that owns the map) so the file is there by night.
- **A 404 from `useStarCatalogue`, or "not a star catalogue file"** (a dev server that answers a missing file with its
  page): the package ships no file; build one with `earthkit-stars-catalogue` and serve it at the URL passed.
- **Two star plugins on one earth**: the second replaces the first's stars and warns. Install one.
- **The sky is off by a few arcseconds against a photograph**: pass `ut1MinusUtcSeconds`.
- **Very wide views on small screens**: past about 0.1° per pixel a star is drawn narrower than a pixel and can shimmer
  as the camera turns.

## Completion

- The night sky shows the real constellations, turning through the night, at `earth.date`.
- `earth.inspect().plugins['@earthkit/stars']` lists the stars drawn.
- `atmosphere.store.getState().starFieldRevision` changed once when the plugin was installed (the sky's shader rebuilt).
