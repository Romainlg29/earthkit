---
name: scatter-rendering
description: >
  Use when objects scattered with @earthkit/scatter (trees, rocks, woods) need to cost less or look better far away:
  simpler levels of detail from a distance (levelsOfDetail), each object switching at its own distance with a dithered
  per-pixel crossfade (levelOfDetailCrossfade), and reading how many draw calls the scatter makes (inspect().drawCalls).
metadata:
  purpose: 'Documents how @earthkit/scatter draws its objects: levels of detail and their crossfade.'
  type: framework
  framework: 'react'
  library: '@earthkit/scatter'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/scatter/src/Scatter.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/react/index.tsx'
requires:
  - '@earthkit/scatter#scatter'
---

# Scatter rendering

Read `@earthkit/scatter#scatter` first: it places the objects. This skill is about drawing them: the cost of each
object on screen and how it looks from afar. By default a scatter draws its geometry at every distance, one instanced
draw per terrain tile and variant, thinned with distance.

## Setup

Nothing to install beyond `@earthkit/scatter`. Every option here is a `Scatter` option or setting.

## Core Patterns

### Levels of detail

Give each geometry simpler versions for objects farther away with `levelsOfDetail`: each a geometry (and optionally its
own material) from a distance in metres, in increasing order. Each object switches at its own distance from the camera,
crossfaded with a per-pixel dither over `levelOfDetailCrossfade` (a share of the switch distance, 0.2 by default; 0
switches at once), so no level shows through the other and nothing needs sorting. A tile draws only the levels its
distances reach: one more draw call per level for the tiles straddling a switch (`inspect().drawCalls`).

```tsx
import { Scatter } from '@earthkit/scatter/react'
import { ConeGeometry } from 'three'

// Created once, outside the component: a new array makes a new plugin.
const tree = new ConeGeometry(2, 9, 12, 3).translate(0, 4.5, 0)
const levels = [
  { distanceMeters: 150, geometry: new ConeGeometry(2, 9, 6).translate(0, 4.5, 0) },
  { distanceMeters: 800, geometry: new ConeGeometry(2, 9, 3).translate(0, 4.5, 0) },
]

export function Woods() {
  return <Scatter name="trees" geometry={tree} levelsOfDetail={levels} />
}
```

With several geometries, pass an array per geometry, or null for one without. Every level shares the objects' attributes
(`attributes`, `scatterAttribute`), and keeps the thinning and the fade at `maximumDistanceMeters`.

### Reading the cost

`scatter.inspect().drawCalls` counts this frame's draws: one per tile, variant and level of detail drawn.
`instancesDrawn` counts the objects drawn, before the per-object fade (each level of detail draws the same instances,
masked to its own distances; out of its band an object is collapsed in the vertex stage and costs no fragments).

## Common Mistakes

- Levels whose `distanceMeters` do not increase, or a flat array of levels for several geometries: rejected with the
  fix. Pass one array per geometry (null for one without).
- A new `levelsOfDetail` array on each render: it makes a new plugin, placing everything again. Create it once.
- Switch distances past `maximumDistanceMeters`: those levels never show. Keep them inside it.
- A crossfade of 0 with very different levels: the switch pops. Keep some crossfade (0.1 to 0.3).

## Completion

- `inspect().drawCalls` is above `inspect().tilesDrawn` when the camera stands near a switch distance (both levels drawn).
- Objects past a switch use the simpler geometry, with no gap or doubled object across the crossfade.
