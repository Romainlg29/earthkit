---
name: place-storms
description: >
  Use when an earthkit globe needs a thunderstorm at a place: a cumulonimbus tower with its anvil and the rain under it,
  placed, moved and shaped by the app (StormClouds, createStorm, CloudStorm, useStormCloudsInstance), its shadow on the
  ground, a storm seen from a plane or from space, several storms along a line.
metadata:
  purpose: 'Documents the StormClouds layer of @earthkit/clouds: placing storms, the fields of one, how they compose with <Clouds>, their cost and limits.'
  type: framework
  framework: 'react'
  library: '@earthkit/clouds'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/clouds/src/storms/StormClouds.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/storms/CloudStorm.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/storms/CloudStorms.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/storms/StormShading.ts'
  - 'Romainlg29/earthkit:packages/clouds/src/react/StormClouds.tsx'
requires:
  - '@earthkit/clouds#clouds'
---

# Place storms

`<Clouds>` spreads clouds over the whole globe from noise. `<StormClouds>` draws only the storms you place, each a tower,
an anvil and the rain under it, lit, hazed and volumetric as the other clouds are. Read the `clouds` skill first for the
setup, the quality levels and the shadows.

## Setup

```tsx
import { Clouds, CloudShadows, StormClouds, useStormCloudsInstance } from '@earthkit/clouds/react'
import { useEffect } from 'react'
import type { Vector3 } from 'three'

function Storm({ position }: { position: Vector3 }) {
  const stormClouds = useStormCloudsInstance()

  useEffect(() => {
    const storm = stormClouds.createStorm()

    storm.position.copy(position) // Earth-centred metres, at any height
    storm.radiusMeters = 4500
    storm.topMeters = 12_000
    storm.anvilRadiusMeters = 22_000
    storm.anvilTopMeters = 11_000 // the tower overshoots it
    storm.anvilDriftMeters = 8000
    storm.rain = 1

    return () => storm.dispose()
  }, [stormClouds, position])

  return null
}

// Inside <Earth>, under a <RenderPipeline> with an <Atmosphere>.
export function Sky({ position }: { position: Vector3 }) {
  return (
    <>
      <Clouds coverage={0.3} />
      <StormClouds>
        <CloudShadows />
        <Storm position={position} />
      </StormClouds>
    </>
  )
}
```

Outside React: `const stormClouds = new StormClouds()`, `earth.addPlugin(stormClouds)`, `stormClouds.createStorm()`.

## Core Patterns

### The fields of a storm

Set them whenever they change, then ask for a frame (`earth.requestFrame()`); nothing compiles again.

- `position`: the point it stands over, in the globe's world axes (Earth-centred metres). Move it with the wind.
- `radiusMeters` (4500), `topMeters` (11 000, above the ellipsoid) and `strength` (1): the main tower.
  Lower ones flank it upwind, out to two and a half radii. `strength` towards 0 eats them from their edges in, for a storm that dies.
- `anvilRadiusMeters` (0, none), `anvilTopMeters` (10 000), `anvilThicknessMeters` (2000) and `anvilDriftMeters` (0): the
  anvil, and how far downwind of the tower its middle is. It is flat on top, up to twice as thick where the tower flares into it
  and a third at its rim. It outlives the tower: thin it to nothing.
- `rain` (0 to 1) and `rainDriftMeters`: the rain, under a shoulder of cloud that drifts with it, downwind of the tower.
- `windDirectionDegrees` (270): where the wind aloft blows from; the anvil and the rain drift the other way.
- `billowRiseMeters` (0): raise it at about the updraft's speed, and the tower boils.

### The layer

- `altitudeMeters` (1000): the base of every storm of the layer.
- `thicknessMeters` (13 000): the room above it. A storm taller than `altitudeMeters + thicknessMeters` is cut flat.
- `densityScale` (1.5), `showerVisibilityMeters` (1500, how far one sees through the heaviest rain; `Infinity` for none),
  `shadows`, `overcast` (the light dims under a storm, by how much of the sky it covers there), `name` (`'storms'`) and
  `quality`: as for `<Clouds>`.

For a storm that grows, rains, flashes and dies on its own, mount `<Storm>` of `@earthkit/weather` in the layer (its
`grow-storms` skill). For lightning in a storm you shape yourself, light it from inside with a `stormClouds.createFlash()` (see the `clouds` skill). `<Lightning>` of
`@earthkit/weather` flashes around the camera, in the `<Clouds>` there, not in placed storms.

### Cost

An empty layer draws nothing. With storms, only the rays that cross one march through it, so a storm far off is cheap and one
overhead costs about as much as a layer of clouds. The 8 nearest storms are drawn.

## Common Mistakes

- **A new storm on every render.** `createStorm()` in an effect, with `dispose()` in its cleanup.
- **Setting `coverage`, `cloudType` or a wind on `<StormClouds>`.** It has none: the storms are its only clouds. Put the
  scattered clouds in a `<Clouds>` beside it.
- **A `<CloudCoverageSource>` or `<WeatherClouds>` inside it.** They drive a `<Clouds>`: the first does nothing here, the second
  replaces the storms' height.
- **Expecting the rain from a plane.** As the shafts of `<Clouds>`, it is drawn for a camera under the layer's base.
- **Two layers of storms with one name.** Give the second its own `name`.

## Completion

- The storm stands where it was placed, with clear air under its anvil's rim, and the ground under it is in its shadow.
- `storm.dispose()` clears it, and the light comes back.
