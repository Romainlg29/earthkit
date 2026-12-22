---
name: cities-at-night
description: >
  Use when an earthkit globe should show lit cities after dark: lights in the windows of 3D buildings
  (MapStyleSource windowLights, setWindowLights), an image of the Earth's city lights or a style's streets shown as
  light on the night side only (Imagery nightLights), dusk, brightness, and why nothing lights up.
metadata:
  purpose: 'Covers lit cities at night: windowLights on 3D buildings and nightLights imagery, both following the sun of the atmosphere.'
  type: core
  library: '@earthkit/globe'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/extrusions/windowLights.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/earth/nightLights.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/nightLight.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/Imagery.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/MapStyleSource.ts'
requires:
  - atmosphere-and-sun
  - 3d-buildings
---

# Cities at night

Two switches, both off by default and both driven by the sun of the `<Atmosphere>`: the windows of 3D buildings, and
imagery that shows as light on the night side. Each comes on as the sun sets over the place (from 1 degree above the
horizon) and is full once it is 7 degrees below it. Neither lights the ground or walls around it: they are what the eye sees.

## Setup

```tsx
import type { StyleSpecification } from '@earthkit/globe/vector'
import { Atmosphere, Earth, EarthProvider, Imagery, MapStyleSource, QuantizedMeshSource, RenderPipeline, Terrain } from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'

declare const cityStyle: StyleSpecification // with a fill-extrusion layer
declare const streetLightStyle: StyleSpecification // the roads alone, in lamp colours

export function CityAtNight() {
  return (
    <EarthProvider initialView={{ center: [-74.012, 40.707], zoom: 15.2, pitchDegrees: -20 }} date={new Date('2026-06-21T02:30:00Z')}>
      <Canvas>
        <Earth>
          <Terrain>
            <QuantizedMeshSource url="https://example.com/terrain" />
          </Terrain>
          <Imagery>
            <MapStyleSource style={cityStyle} windowLights />
          </Imagery>
          <Imagery nightLights={0.35}>
            <MapStyleSource style={streetLightStyle} />
          </Imagery>
          <RenderPipeline>
            <Atmosphere />
          </RenderPipeline>
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

## Core Patterns

### Windows of 3D buildings

`windowLights` is `true` or settings: `litShare` (0 to 1, default 0.4), `color` (default `'#ffc98a'`), `intensity`
(default 1), `floorHeightMeters` (3.2) and `spacingMeters` (2.8). They change live. The windows are a grid made in the
shader from the walls: no texture, no more data per building, the same windows lit on every visit. From afar,
where a window is finer than a pixel, a wall takes their mean glow.

```ts
import { MapStyleSource } from '@earthkit/globe'

const style = new MapStyleSource({ url: 'https://example.com/style.json', windowLights: { litShare: 0.5 } })

// Late at night fewer windows stay lit; `false` turns them off.
style.setWindowLights({ litShare: 0.12, color: '#ffd9a8' })
```

### The Earth's city lights from space

An image or tiles of city lights (NASA's Black Marble, for example) as its own `<Imagery>`, over the day imagery.
`nightLights` is its brightness, 1 for the image's own. Black in the image is no light.

```tsx
import { Imagery, RasterTileSource } from '@earthkit/globe/react'

export const EarthLayers = () => (
  <>
    <Imagery>
      <RasterTileSource url="https://example.com/day/{z}/{x}/{y}.jpg" />
    </Imagery>
    <Imagery nightLights={0.6}>
      <RasterTileSource url="https://example.com/night/{z}/{x}/{y}.png" levels={9} attribution="NASA Earth Observatory" />
    </Imagery>
  </>
)
```

In vanilla code: `new Imagery({ sources, nightLights: 0.6 })`, or set `imagery.nightLights` later (null for an ordinary layer).

### Streets as rows of lamps

A second style with the roads alone, in warm colours with a wide `line-blur`, in an `<Imagery nightLights>`: the streets
glow at night and the layer is unseen by day. Leave out its background layer, which would light the whole ground.

### Bloom

Lights read as lights with a little `<Bloom>` from `@earthkit/postprocessing`.

## Common Mistakes

### HIGH: No atmosphere

Without `<Atmosphere>` there is no night: neither windows nor night layers show. Check `earth.atmosphere` and the
`date` of the `<EarthProvider>`, in UTC.

### MEDIUM: Expecting the lights on the flat map

Both belong to the globe: the flat map has no night, and they fade out as it unrolls.

### MEDIUM: A map with labels or a background as night lights

Everything the layer draws becomes light. Give night lights a style of their own.

## Completion

- `<Atmosphere>` is mounted and the date puts the place in the dark.
- By day the scene looks as it did before.
- A test reads pixels at night and by day, with a fixed `date`.
