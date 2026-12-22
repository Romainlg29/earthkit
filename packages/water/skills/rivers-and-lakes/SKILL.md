---
name: rivers-and-lakes
description: >
  Use when an earthkit globe should show rivers that flow and lakes from map data: InlandWater from @earthkit/water or
  <InlandWater> from @earthkit/water/react on GeoJSON or a map style's vector tiles (OpenMapTiles water and waterway),
  flow direction and speed, river width, silt, ripples, rapids, reading the current at a point (flowAt), and using it
  beside the sea (<Water>).
metadata:
  purpose: 'Covers rivers that flow and lakes from map features: the data they need, settings, reading the current, and the sea beside them.'
  type: framework
  framework: 'react'
  library: '@earthkit/water'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/water/src/inland/InlandWater.ts'
  - 'Romainlg29/earthkit:packages/water/src/inland/inlandWaterSettings.ts'
  - 'Romainlg29/earthkit:packages/water/src/inland/inlandWaterFeatures.ts'
  - 'Romainlg29/earthkit:packages/water/src/inland/inlandWaterShading.ts'
  - 'Romainlg29/earthkit:packages/water/src/react/InlandWater.tsx'
requires:
  - '@earthkit/globe#map-styles'
---

# Rivers and lakes

`<InlandWater>` draws water on the terrain from map features: polygons are the water, lines are the rivers' middles and
say which way it flows. A line with no polygon is a river as wide as its class or `width`. It is separate from the sea
(`<Water>`), needs no water mask, and works with or without it.

## Setup

From a vector map: both layers must be read by a style layer, and one that is not visible is enough.

```tsx
import type { MapStyleSource as MapStyleSourceImpl } from '@earthkit/globe'
import type { StyleSpecification } from '@earthkit/globe/vector'
import { Imagery, MapStyleSource } from '@earthkit/globe/react'
import { InlandWater } from '@earthkit/water/react'
import { useMemo, useState } from 'react'

const style: StyleSpecification = {
  version: 8,
  sources: {
    satellite: { type: 'raster', tiles: ['https://example.com/satellite/{z}/{x}/{y}.jpg'], tileSize: 256 },
    map: { type: 'vector', url: 'https://example.com/openmaptiles.json' },
  },
  layers: [
    { id: 'satellite', type: 'raster', source: 'satellite' },
    { id: 'water', type: 'fill', source: 'map', 'source-layer': 'water', layout: { visibility: 'none' } },
    { id: 'waterway', type: 'line', source: 'map', 'source-layer': 'waterway', layout: { visibility: 'none' } },
  ],
}

export function Rivers() {
  const [mapStyleSource, setMapStyleSource] = useState<MapStyleSourceImpl | null>(null)
  const source = useMemo(
    () => (mapStyleSource === null ? null : { mapStyleSource, sourceId: 'map', waterFilter: ['!=', ['get', 'class'], 'ocean'] }),
    [mapStyleSource],
  )

  return (
    <>
      <Imagery>
        <MapStyleSource ref={setMapStyleSource} style={style} />
      </Imagery>
      <InlandWater source={source} />
    </>
  )
}
```

`waterLayer` and `flowLayer` name the source layers (`'water'` and `'waterway'` by default, as in OpenMapTiles).

## Core Patterns

### Your own rivers

```tsx
import { InlandWater } from '@earthkit/water/react'
import type { InlandWaterData, InlandWaterFeature } from '@earthkit/water'

declare const rivers: InlandWaterData // GeoJSON: polygons, and lines drawn downstream

// Outside the component: a new function reads the water again.
const speed = (river: InlandWaterFeature) => (river.properties?.['kind'] === 'torrent' ? 3 : 0.8)

export const Rivers = () => <InlandWater data={rivers} speedMetersPerSecond={speed} />
```

Draw lines downstream: that is the way the water goes. `lineWidthMeters` is a number or a function too; by default
`riverWidthMeters` reads the feature's `width`, else its class (river and canal 10 m, stream 2.5 m, ditch 1.5 m).

The flow spreads from a line through the water around it, slowing until it stops some hundred metres away. A lake with no
line stays still beside a stream, as long as three texels of land part them (6 m near the camera, 216 m far away); one that a river's line crosses moves along the line only.

### How the water looks

All live, none rebuilds a shader: `silt` (0 clear, 1 in flood) and `siltColor`, `bedColor`, `bankSlope` and
`maximumDepthMeters` (how fast the bed drops from view), `chlorophyllMilligramsPerCubicMeter` (greener), `rippleStrength`,
`windSpeedMetersPerSecond` and `windDirectionDegrees` (ripples on still water), `rapids` (white water where the bed drops
along the flow, 0 for none), `flowSpeedFactor` and `opacity`.

### Float something down the river

```ts
import type { InlandWater } from '@earthkit/water'

declare const water: InlandWater

const flow = water.flowAt(7.853, 46.688)

if (flow !== null) console.log(flow.eastMetersPerSecond, flow.northMetersPerSecond, flow.bankDistanceMeters)
```

`flowAt` reads the map around the camera: null on land, and farther away than it reaches. Call `water.reload()` when the
features of a `source` changed.

### With the sea

`<Water>` shades where the terrain's water mask says water, lakes included; `<InlandWater>` draws over it. Filter the ocean
out of its polygons, as in Setup, or it covers the waves.

### How far it reaches

It draws about 18 km around the camera, in three maps: 2 m a texel to 500 m, then 12 m, then 72 m. The imagery shows past
them. Maps are built on the main thread within 2 ms a frame as the camera moves on.

## Common Mistakes

### HIGH: Lakes and rivers, but nothing flows

Without lines (`flowLayer`) every polygon is still water. Check that the style has a layer reading `waterway`.

### HIGH: The river runs uphill

Its line is drawn the wrong way round: reverse the coordinates.

### MEDIUM: New `data` or functions every render

They are compared by identity: keep them outside the component or in `useMemo`, or the water is read again each render.

## Completion

- `flowAt` in the middle of a river gives the current's direction, and null on the bank.
- The sea, if any, still shows its waves.
