---
name: show-moon
description: >
  Use when an earthkit globe needs the real Moon: at its true place in the sky for the map's date and the viewer's place
  (a few arcseconds, good enough for a telescope's field of view), with its phase, its libration (the face nodding as it
  does), a map of its seas and craters, and the faint earthshine on its night side; the Moon's position, distance,
  orientation or libration as numbers; or a close-up of the Moon through a narrow field of view.
metadata:
  purpose: 'Documents @earthkit/moon: the Moon plugin and <Moon>, useMoonMap and the map it expects, earthshine, the ephemeris and orientation functions and what limits the accuracy.'
  type: framework
  framework: 'react'
  library: '@earthkit/moon'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/moon/src/Moon.ts'
  - 'Romainlg29/earthkit:packages/moon/src/moonEphemeris.ts'
  - 'Romainlg29/earthkit:packages/moon/src/moonOrientation.ts'
  - 'Romainlg29/earthkit:packages/moon/src/react/index.tsx'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/atmosphere/NightSky.ts'
requires:
  - '@earthkit/globe#atmosphere-and-sun'
---

# The real Moon

Read `@earthkit/globe#atmosphere-and-sun` (the atmosphere and its night sky) first.

The atmosphere draws a Moon by default: the right phase and brightness, placed to about 0.3°, a plain grey disk.
`@earthkit/moon` replaces it with the real one:

- its place from ERFA's `moon98` (Meeus' series with Simon's arguments: 3″ RMS, 18″ at worst against the full lunar
  theory from 1950 to 2100; dates before 2017 add up to 0.55″ for each second TT − UTC was below today's 69.184 s,
  about 13″ in 1975), turned to the sky of date by IAU 2006 precession, IAU 2000B nutation and the Earth
  rotation angle (from `@earthkit/stars`), and seen from the camera, so its parallax (up to 1°) is right;
- its orientation from the IAU's rotation model, so the face it shows nods by its libration (up to 8° in longitude and
  7° in latitude) and its axis leans as it does in the sky;
- a map of its surface when the app passes one, or a made-up mottled surface;
- earthshine: the sunlit Earth lighting the Moon's night side, strongest at a thin crescent.

Its light still comes from the atmosphere: the moonlit sky, the ground lit by the Moon and its glint on water follow the
plugin's Moon. The package ships no map: the app passes one it may use.

## Setup

```sh
pnpm add -E @earthkit/moon @earthkit/stars @earthkit/globe three@0.187.0
```

The map is an equirectangular image of the whole Moon in selenographic coordinates: longitude 0 (the middle of the near
side) at the centre, east to the right, north at the top. NASA's CGI Moon Kit `lroc_color_poles_1k.jpg` (1024 × 512,
136 kB, from the LRO camera's mosaic) is one; check its terms and credit it as the page asks. Serve it with the app: the
library fetches nothing, `useMoonMap` downloads the URL the app passes. A 1024-pixel map is sharp down to a field of view of
about 2° (the Moon is half a degree wide); use a 2k or 4k map for a narrower telescope view. Pass a loaded texture.

```tsx
import { Canvas } from '@react-three/fiber'
import { Atmosphere, Earth, EarthProvider, RenderPipeline } from '@earthkit/globe/react'
import { Moon, useMoonMap } from '@earthkit/moon/react'

export const MoonlitMap = () => {
  const map = useMoonMap('/lroc_color_poles_1k.jpg')

  return (
    <EarthProvider date={new Date('2026-12-25T07:00:00Z')}>
      <Canvas>
        <Earth>
          <RenderPipeline>
            <Atmosphere />
            <Moon map={map} />
          </RenderPipeline>
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

## Core Patterns

### Earthshine

`earthshineIntensity` scales the Earth's light on the Moon (1, the default, is physical: the Earth's geometric albedo
0.37 at its phase seen from the Moon). Physically it is about ten thousand times fainter than the sunlit crescent, so at
an exposure that shows the crescent it is barely there; raise it to show the night side clearly, or 0 to leave it out.
It is a uniform: change it every frame if you like.

```tsx
import { Moon } from '@earthkit/moon/react'

export const ShowNightSide = () => <Moon earthshineIntensity={30} />
```

### Arcsecond accuracy

The sky turns with UT1, which drifts from UTC by up to 0.9 s: 13.5″ on the sky. Pass the current UT1 − UTC from IERS
Bulletin A as `ut1MinusUtcSeconds` when that matters, as for `@earthkit/stars`. Polar motion (under 0.5″) is left out.

### Looking at the Moon

`moon.position` is the Moon's centre in ECEF kilometres as of the last frame; `getPositionECEF(date, target)` computes it
for any date. Its direction from the viewer, in the viewer's east, north and up, gives the heading and pitch to aim a
camera. A field of view of 1° to 2° fills the screen with it.

```ts
import type { Earth } from '@earthkit/globe'
import { eastNorthUpAxes, geodeticToEarthCentered } from '@earthkit/globe/geodesy'
import type { Moon } from '@earthkit/moon'

declare const earth: Earth
declare const moon: Moon

const [longitude, latitude] = [0.1423 * (Math.PI / 180), 42.9364 * (Math.PI / 180)]
const viewer = [0, 0, 0]

geodeticToEarthCentered(longitude, latitude, 2877, viewer)
const { east, north, up } = eastNorthUpAxes(longitude, latitude)
const toMoon = moon.position.clone().multiplyScalar(1000).sub({ x: viewer[0]!, y: viewer[1]!, z: viewer[2]! }).normalize()
const along = (axis: [number, number, number]) => toMoon.x * axis[0] + toMoon.y * axis[1] + toMoon.z * axis[2]

void earth.camera.flyTo({
  center: [0.1423, 42.9364, 2877],
  distanceMeters: 30,
  headingDegrees: (Math.atan2(along(east), along(north)) * 180) / Math.PI,
  pitchDegrees: (Math.asin(along(up)) * 180) / Math.PI,
})
```

### Vanilla

```ts
import type { Earth } from '@earthkit/globe'
import { Moon } from '@earthkit/moon'
import { TextureLoader } from 'three'

declare const earth: Earth

const moon = new Moon({ map: await new TextureLoader().loadAsync('/lroc_color_poles_1k.jpg'), ut1MinusUtcSeconds: 0.05 })

earth.addPlugin(moon)
// Later: earth.removePlugin(moon) puts the atmosphere's Moon back; moon.dispose() after that; the map is the app's to dispose of.
```

### The numbers on their own

The functions behind the plugin are exported: `getMoonEclipticPlace` (longitude, latitude and distance on the mean
ecliptic of date), `getMoonCelestialPosition` (GCRS, kilometres), `getMoonTerrestrialPosition` (ECEF, kilometres),
`getMoonOrientation` (GCRS to the Moon's body frame) and `getLibration` (the selenographic longitude and latitude of the
point facing the observer).

```ts
import { getLibration, getMoonCelestialPosition } from '@earthkit/moon'
import { Vector3 } from 'three'

const date = new Date('2026-12-25T07:00:00Z')
const fromEarth = getMoonCelestialPosition(date, new Vector3())
const libration = getLibration(date, fromEarth, { longitudeRadians: 0, latitudeRadians: 0 })
```

## Common Mistakes

- **The Moon looks the same as before**: the plugin needs an `<Atmosphere>` on the same earth; the map shows once it has
  loaded and the sky's shader has built again with it, a moment after the rest.
- **A plain mottled Moon**: no map was passed, or `useMoonMap` failed (the error is logged: a 404, or a dev server that
  answers a missing file with its page).
- **Seas in the wrong place, or a mirrored Moon**: the map is not equirectangular with longitude 0 at the centre and
  north at the top. Most global lunar mosaics are; some are centred on longitude 180.
- **A new plugin on every render**: `map` makes the plugin; pass the same texture (as `useMoonMap` returns it) rather
  than a new one each render.
- **Two Moon plugins on one earth**: the second replaces the first's surface and warns. Install one.

## Completion

- The Moon is at its place in the sky for `earth.date`, with its seas where they show from that place and time.
- `earth.inspect().plugins['@earthkit/moon']` gives its distance and the earthshine.
- `atmosphere.store.getState().nightSkyRevision` changed once when the plugin was installed (the sky's shader rebuilt).
