---
name: clouds
description: >
  Use when an earthkit globe needs clouds or weather in the sky: a cloud layer over the whole globe with no data,
  partly cloudy to overcast (coverage), cloud height and thickness, clouds drifting with the wind, clouds lit by the
  atmosphere's sun at sunset and hazed with distance, seen from orbit, from a plane above them or from the ground
  under them, the same clouds every load (seed), clouds on phones (quality).
metadata:
  purpose: 'Documents @earthkit/clouds: the Clouds plugin and <Clouds> component, its settings and quality levels, how it draws (a shell in the radiance stage) and how it composes with the atmosphere and the flat map.'
  type: framework
  framework: 'react'
  library: '@earthkit/clouds'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/react-three-earth:packages/clouds/src/Clouds.ts'
  - 'Romainlg29/react-three-earth:packages/clouds/src/shell.ts'
  - 'Romainlg29/react-three-earth:packages/clouds/src/react/index.tsx'
  - 'Romainlg29/react-three-earth:packages/react-three-earth/src/plugins/renderPasses.ts'
requires:
  - '@earthkit/globe#getting-started'
  - '@earthkit/globe#atmosphere-and-sun'
---

# Clouds

Read `@earthkit/globe#getting-started` first. `@earthkit/clouds` draws a cloud layer over the whole globe, as a plugin.
It needs no input: the clouds come from seeded fractal noise, a weather noise that makes some regions cloudy and
others clear, and a cloud noise that shapes single clouds in them.

The layer is a thin shell at `altitudeMeters` above the ellipsoid, drawn as a render pass in the `radiance` stage: each
pixel's ray meets it once (its top from above, its base from below), and terrain in front hides it. Under
`<Atmosphere>` the clouds are lit by its sun and sky at their own height, so they redden at sunset and go dark at night,
are white on top and grey underneath when thick, show a silver lining against the sun, and are hazed by the air between
them and the camera. Without an atmosphere they are drawn white, as on a map.

## Setup

```tsx
import { Atmosphere, Earth, QuantizedMeshSource, Terrain } from '@earthkit/globe/react'
import { Clouds } from '@earthkit/clouds/react'

export function Globe({ url }: { url: string }) {
  return (
    <Earth>
      <Terrain>
        <QuantizedMeshSource url={url} />
      </Terrain>
      <Atmosphere />
      <Clouds />
    </Earth>
  )
}
```

`<Clouds>` installs a `Clouds` plugin while mounted and applies its props as they change. Vanilla:

```ts
import type { Earth } from '@earthkit/globe'
import { Clouds } from '@earthkit/clouds'

export function addClouds(earth: Earth): Clouds {
  const clouds = new Clouds({ coverage: 0.6 })
  earth.addPlugin(clouds) // earth.removePlugin(clouds) takes it off
  return clouds
}
```

## Core Patterns

### Settings

```tsx
import { Clouds } from '@earthkit/clouds/react'

export function Weather() {
  return <Clouds coverage={0.7} altitudeMeters={2000} densityScale={1.5} windMetersPerSecond={15} seed={4} />
}
```

- `coverage`: the share of the sky under cloud, 0 (clear) to 1 (overcast). Default 0.5.
- `altitudeMeters`: the layer's height, 100 to 20 000. Default 3000. Low cumulus sit at 1000 to 2000, high cloud at
  6000 and more.
- `densityScale`: the clouds' thickness. Under 1 thinner, paler clouds that let the ground through; over 1 opaque
  clouds with grey bases. Default 1.
- `windMetersPerSecond`: carries the clouds eastward (negative westward) and slowly reshapes them. Default 0. Non-zero
  keeps frames coming while the clouds show, on hosts that render on demand.
- `weatherSizeMeters` (default 1 000 000) and `cloudSizeMeters` (default 20 000): the coarsest scales of the two noises.
  Smaller `cloudSizeMeters` makes smaller, more scattered clouds.
- `seed`: an integer from 0 to `MAXIMUM_SEED` (2³¹ - 1); the same seed draws the same clouds. Default 1.

Changing the settings updates uniforms only. Outside React: `clouds.setSettings({ ...clouds.settings, coverage: 0.8 })`;
`setSettings` replaces all settings, so spread the current ones. Out-of-range values throw an error stating the fix and
change nothing. `clouds.state` has the resolved settings, and `earth.inspect().plugins.clouds` the same plus the quality.

### Quality on phones

`quality` is read once: `'high'` (more octaves of noise, clouds down to about 600 m), `'low'` (fewer octaves, clouds
down to about 2.5 km) or `'auto'` (default): low on a touch screen, high otherwise. See `CLOUD_QUALITY_LEVELS`. Octaves
finer than a few pixels are skipped either way, so the layer costs least from far away.

```ts
import { Clouds } from '@earthkit/clouds'

const clouds = new Clouds({ quality: 'low' })
```

### Close to the layer and the flat map

A flat layer reads as a sheet up close, so the clouds fade out as the camera comes within about a kilometre of
`altitudeMeters` (`CLOUD_FADE_END_METERS` to `CLOUD_FADE_START_METERS`), above or below. They also fade out on the way to
the flat map (`earth.setView('2d')`).

## Common Mistakes

### HIGH: A new `Clouds` every render

```tsx
import { Earth } from '@earthkit/globe/react'
import { Clouds } from '@earthkit/clouds'

// Wrong: a new plugin (and shader) on every render
export function Wrong() {
  return <Earth plugins={[new Clouds()]} />
}
```

Use `<Clouds>` from `@earthkit/clouds/react`, or create the plugin once (`useState(() => new Clouds())`).

### MEDIUM: Expecting lit clouds without the atmosphere

The sun, the sky's light and the haze come from `<Atmosphere>`. Without it the clouds are flat white.

### MEDIUM: Two cloud plugins

The name (`'clouds'`) is unique on an earth: a second `Clouds` throws. Give each its own `name` (and a different
`altitudeMeters`) to layer two.

## Completion

- White clouds cover about `coverage` of the globe from orbit, and none at coverage 0.
- Under `<Atmosphere>`, cloud tops are white by day and red at sunset, bases grey from below, far clouds hazed.
- On the flat map, no clouds.
