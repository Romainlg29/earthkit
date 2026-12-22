---
name: grass
description: >
  Use when an earthkit globe needs grass or meadows: blades on the terrain around the camera and a shaded meadow to the
  horizon (Grass from @earthkit/scatter/grass, <Grass> from @earthkit/scatter/react), blade height, colours, dry
  patches, wind and gusts, slope and elevation limits, keeping grass inside meadows and parks of a map or out of roads
  and rivers, its cost, and checking what it draws.
metadata:
  purpose: 'Covers grass on the terrain: blades near the camera, the meadow shaded past them, where they grow, wind, cost and inspection.'
  type: framework
  framework: 'react'
  library: '@earthkit/scatter'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/scatter/src/grass/Grass.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/grass/grassSettings.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/grass/GrassChunks.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/grass/GrassCoverage.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/grass/meadowShading.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/react/Grass.tsx'
requires:
  - '@earthkit/scatter#scatter'
---

# Grass and meadows

`<Grass>` needs no model and no data. Around the camera it draws blades standing on the ground, bending in the gusts;
they thin out and widen with distance, and past the last one the ground is shaded as the same meadow, in the same
colours, patches and gusts. Use a `<Scatter>` for trees and rocks, and this for the ground between them.

## Setup

```tsx
import { Earth, Imagery, QuantizedMeshSource, RasterTileSource, Terrain } from '@earthkit/globe/react'
import { Grass } from '@earthkit/scatter/react'

export const Pasture = () => (
  <Earth>
    <Terrain>
      <QuantizedMeshSource url="https://example.com/terrain" />
    </Terrain>
    <Imagery>
      <RasterTileSource url="https://example.com/satellite/{z}/{x}/{y}.jpg" />
    </Imagery>
    <Grass bladeHeightMeters={0.5} windSpeedMetersPerSecond={6} />
  </Earth>
)
```

In vanilla code, `Grass` is a plugin:

```ts
import type { Earth } from '@earthkit/globe'
import { Grass } from '@earthkit/scatter/grass'

declare const earth: Earth

const grass = new Grass({ bladeHeightMeters: 0.5 })
earth.addPlugin(grass)
grass.setSettings({ ...grass.settings, dryness: 0.8 })
```

## Core Patterns

### Settings

Every setting changes live, and none rebuilds a shader. The ones to reach for first:

| Setting | Default | What it does |
| --- | --- | --- |
| `spacingMeters` | 0.1 | From one blade to the next near the camera: the main cost |
| `distanceMeters` | 140 | How far blades are drawn; the meadow takes over |
| `meadowDistanceMeters` | 4000 | How far the shaded meadow reaches; imagery past it |
| `meadowOpacity` | 0.85 | How much the meadow covers the imagery, 0 for blades alone |
| `bladeHeightMeters`, `bladeWidthMeters` | 0.45, 0.03 | A blade's size |
| `rootColor`, `tipColor`, `dryColor`, `dryness` | greens, straw, 0.3 | Colours, and the share of dry patches |
| `slopeDegrees`, `elevationMeters` | [0, 38], [1, 2400] | Where it can grow: `[least, most]` |
| `windSpeedMetersPerSecond`, `windDirectionDegrees` | 5, 90 | Gusts, and where they blow towards |

### Only in the meadows of a map

A `<ScatterFeatureSource>` or `<ScatterDensitySource>` child keeps the grass to the app's data, as in a `<Scatter>`.
With `weight={0}` and `outsideWeight={1}` it keeps it out instead: off roads, lakes and rivers.

```tsx
import { Grass, ScatterFeatureSource } from '@earthkit/scatter/react'
import type { ScatterFeatureData } from '@earthkit/scatter'

declare const landUse: ScatterFeatureData

export const Parks = () => (
  <Grass>
    <ScatterFeatureSource data={landUse} filter={['in', ['get', 'landuse'], ['literal', ['meadow', 'grass', 'park']]]} />
  </Grass>
)
```

### Down at eye level

The map's controls stop 10 m over the ground. To walk in the grass, use `FirstPersonController` from `@earthkit/controls`.

### What it costs

Two draw calls and no shadow pass. The number of blades follows `spacingMeters` and `distanceMeters`: on a phone,
start with `spacingMeters={0.14}` and `distanceMeters={90}`. `grass.inspect()` gives `blades`, `chunks` and `drawCalls`.

## Common Mistakes

### HIGH: Grass on the sea or in rivers

It avoids water only where the terrain says there is some (a water mask: `<QuantizedMeshWaterMask>`). For rivers from map
data, keep it out with a `<ScatterFeatureSource weight={0} outsideWeight={1}>`.

### MEDIUM: Grass under photogrammetry

Grass stands on the terrain, never on a `<Tileset>`: where photogrammetry replaces the ground, keep it off with a density map.

### MEDIUM: Blades expected from high up

From more than `distanceMeters` over the ground only the shaded meadow shows, and on the flat map nothing does.

### MEDIUM: Imagery hidden under the meadow

`meadowOpacity` covers the imagery with the grass's colours. Lower it where the satellite image should show.

## Completion

- `grass.inspect().drawn` is true with the camera near the ground, and `blades` fits the device's budget.
- No grass stands on water, roads or roofs the app cares about.
