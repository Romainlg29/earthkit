---
name: draw-data-layers
description: >
  Use when data should be drawn over an earthkit globe or flat map as arcs between places (flights, trade, migration),
  columns or bars whose height is a value (population, sales), or lines whose pulses show which way something flows
  (traffic, rivers, pipelines, power grids), or when the map needs a graticule: a longitude and latitude grid with its
  numbers at the edges. deck.gl style layers: ArcLayer, ColumnLayer. Covers Arcs, Columns, FlowLines, Graticule and picking.
metadata:
  purpose: 'Documents the Arcs, Columns, FlowLines and Graticule plugins of @earthkit/data-layers, their settings and picking.'
  type: framework
  framework: 'react'
  library: '@earthkit/data-layers'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/data-layers/src/Arcs.ts'
  - 'Romainlg29/earthkit:packages/data-layers/src/Columns.ts'
  - 'Romainlg29/earthkit:packages/data-layers/src/FlowLines.ts'
  - 'Romainlg29/earthkit:packages/data-layers/src/Graticule.ts'
  - 'Romainlg29/earthkit:packages/data-layers/src/react/index.tsx'
  - 'Romainlg29/earthkit:apps/playground/src/examples/LayersExample.tsx'
requires:
  - '@earthkit/globe#getting-started'
---

# Draw data layers

Read `@earthkit/globe#getting-started` first. Each layer is a plugin: a component inside `<Earth>`, or a class for
`earth.addPlugin`. They hold on the globe and on the flat map, and are drawn in one call each.

## Setup

```tsx
import { Earth } from '@earthkit/globe/react'
import type { Arc, Column } from '@earthkit/data-layers'
import { Arcs, Columns } from '@earthkit/data-layers/react'

const flights: Arc[] = [
  { from: [2.35, 48.86], to: [-74.01, 40.71], color: '#4dabf7', toColor: '#ff6b6b' },
  { from: [2.35, 48.86], to: [139.69, 35.69] },
]
const cities: Column[] = [
  { position: [2.35, 48.86], heightMeters: 220_000, color: '#ffa94d' },
  { position: [139.69, 35.69], heightMeters: 740_000, color: '#ff6b6b' },
]

export const Data = () => (
  <Earth>
    <Arcs arcs={flights} flow={{ perSecond: 0.3 }} widthPixels={2.5} />
    <Columns columns={cities} radiusMeters={40_000} />
  </Earth>
)
```

## Core Patterns

### Arcs

An arc follows the great circle and rises by `heightRatio` of the distance (0.15), or to its own `apexHeightMeters`.
`flow` sends pulses from `from` to `to`: `count` at once, `perSecond`, `length`, and `baseOpacity` for the line between them.
Without `flow` the arcs stand still, and the map draws no frame for them.

### Columns

`heightMeters` is the column's height: scale your values (`people * 0.02`), or set `heightScale` for all. `sides` makes bars
(4), hexagons (6, the default) or round columns (24). They stand on the terrain; `heightReference="ellipsoid"` skips
reading it. Pass a `material` of your own for another look: it stays yours to dispose.

### Flow lines

```tsx
import type { FlowLine } from '@earthkit/data-layers'
import { FlowLines } from '@earthkit/data-layers/react'

const roads: FlowLine[] = [{ coordinates: [[6.86, 45.92], [6.9, 45.95], [6.93, 45.97]], widthPixels: 5, color: '#ffd43b' }]

export const Traffic = () => <FlowLines lines={roads} speedMetersPerSecond={120} spacingMeters={400} />
```

Pulses go from the first coordinate to the last, at the same speed on every line; a negative speed runs them backwards.
Heights are above the ground, 5 m clear of it by default (`heightOffsetMeters`).

### Which item was clicked

`pick` returns an index into the layer's own list.

```ts
import type { Arcs } from '@earthkit/data-layers'
import type { Earth } from '@earthkit/globe'

export const logClickedArc = (earth: Earth, arcs: Arcs) => {
  earth.addEventListener('click', ({ screen }) => {
    const index = arcs.pick(screen)

    if (index !== null) console.log(arcs.arcs[index])
  })
}
```

### A longitude and latitude grid

The lines are draped on the terrain, closer together as the camera goes down. `useGraticuleLabels` gives the number of each
line where it leaves the screen; the app writes them.

```tsx
import type { Graticule as GraticulePlugin } from '@earthkit/data-layers'
import { Graticule, useGraticuleLabels } from '@earthkit/data-layers/react'
import { useState } from 'react'

const Labels = ({ graticule }: { graticule: GraticulePlugin | null }) =>
  useGraticuleLabels(graticule).map(({ text, edge, xPixels, yPixels }) => (
    <span
      key={`${edge} ${text}`}
      style={{ position: 'absolute', left: xPixels, top: yPixels, transform: edge === 'bottom' ? 'translate(-50%, -100%)' : 'translate(4px, -50%)' }}
    >
      {text}
    </span>
  ))

export const useGrid = () => {
  const [graticule, setGraticule] = useState<GraticulePlugin | null>(null)

  // The first goes inside <Earth>, the second over the canvas.
  return { layer: <Graticule ref={setGraticule} opacity={0.4} />, labels: <Labels graticule={graticule} /> }
}
```

## Common Mistakes

### HIGH: Building the list inside the component

`arcs`, `columns` and `lines` are laid again when the array changes. Make them at module level, or with `useMemo`.
Settings (`flow={{ … }}`) compare by value, so an inline object is fine.

### MEDIUM: Two layers of the same kind with one name

Plugins are known by name: two `<Arcs>` need two names (`name="imports"`).

### MEDIUM: Lines that go into the ground

An arc between two near places on high ground follows heights above the ellipsoid. Give both ends their terrain height
(third number), or use `<FlowLines>`, whose heights are above the ground.

## Completion

- Every arc, column and line shows on the globe and after switching to the flat map.
- `pick` returns the index of what is under the pointer, and null beside it.
- Without `flow`, `<FlowLines>` or wind, a still camera draws no frame.
