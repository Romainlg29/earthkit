---
name: scatter-objects
description: >
  Use when an app needs to know where objects scattered with @earthkit/scatter stand: find the trees or rocks near a
  point (objectsWithin, nearest first, with variant and scale), react when a tile's objects are placed or removed
  (onTilePlaced, onTileRemoved) to add colliders, pick targets or count objects, or vary a material per object
  (scatterRandom).
metadata:
  purpose: 'Documents reading @earthkit/scatter objects from the app: queries near a point, tile events and per-object random numbers in materials.'
  type: framework
  framework: 'react'
  library: '@earthkit/scatter'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/scatter/src/Scatter.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/scatterTypes.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/foliage.ts'
requires:
  - '@earthkit/scatter#scatter'
---

# Scatter objects

Read `@earthkit/scatter#scatter` first: it places the objects. A scatter keeps no list of objects for the app: they
live per terrain tile, in GPU buffers, placed in a worker as tiles load. This skill reads them back.

## Setup

Get the plugin: `new Scatter(...)` in vanilla code, or the `ref` of a `<Scatter>`.

```tsx
import type { Scatter as ScatterPlugin } from '@earthkit/scatter'
import { Scatter } from '@earthkit/scatter/react'
import { useState } from 'react'
import { ConeGeometry } from 'three'

const tree = new ConeGeometry(2, 9, 6).translate(0, 4.5, 0)

export function Forest() {
  // The plugin, once mounted: query it or listen to it in an effect.
  const [trees, setTrees] = useState<ScatterPlugin | null>(null)
  return <Scatter name="trees" geometry={tree} ref={setTrees} />
}
```

## Core Patterns

### Objects near a point

`scatter.objectsWithin(center, radiusMeters, limit?)` returns the placed objects within the radius of a point in world
coordinates, nearest first: `{ position, distanceMeters, variant, scale, tile }`. It covers every object placed on the
tiles seen last frame, including those thinned out with distance, at the positions they are drawn (exaggeration included).
Tiles out of reach are skipped from their bounds, so a small radius is cheap; it still runs on the main thread, so
query on an event (a click, a step of the player), not every frame over a large radius.

```ts
import { Scatter } from '@earthkit/scatter'
import { ConeGeometry, Vector3 } from 'three'

const trees = new Scatter({ name: 'trees', geometry: new ConeGeometry(2, 9, 6).translate(0, 4.5, 0) })

export function nearestTree(point: Vector3): Vector3 | null {
  return trees.objectsWithin(point, 50, 1)[0]?.position ?? null
}
```

For a geographic point, take the world position from the earth first (an `Anchor`, or `earth.unproject` for
the ground under the pointer).

### Tile events

`onTilePlaced(listener)` runs once a tile's objects are placed (and again each time they are placed again), with
`{ tile, objectCount }`; `onTileRemoved(listener)` when they go (the tile unloaded, or new placement settings). Both
return the function that stops listening. A tile the terrain replaced with finer ones stays placed, hidden, until it
is evicted (a few dozen at most), so it holds the same objects as its children meanwhile: use events for bookkeeping
per tile, and `objectsWithin` (seen tiles only) for what stands somewhere now.

```ts
import { Scatter } from '@earthkit/scatter'
import { ConeGeometry } from 'three'

const trees = new Scatter({ name: 'trees', geometry: new ConeGeometry(2, 9, 6).translate(0, 4.5, 0) })
const counts = new Map<object, number>()
const stopPlaced = trees.onTilePlaced(({ tile, objectCount }) => counts.set(tile, objectCount))
const stopRemoved = trees.onTileRemoved(({ tile }) => counts.delete(tile))

export function stopCounting(): void {
  stopPlaced()
  stopRemoved()
}
```

### A number per object in a material

`scatterRandom(salt?)` is a TSL node: a number from 0 to 1 of each object's own, from its cell in the placement
hierarchy, so the same under any tile, exaggeration or load; another `salt` draws another. It reads 0.5 in an impostor's bake, so impostors take the middle of the variation.
`createFoliageMaterial` (see `@earthkit/scatter#scatter-rendering`) uses it for colour variation.

```ts
import { scatterRandom } from '@earthkit/scatter'
import { mix, vec3 } from 'three/tsl'
import { MeshStandardNodeMaterial } from 'three/webgpu'

const leaves = new MeshStandardNodeMaterial({ roughness: 0.9 })
leaves.colorNode = mix(vec3(0.2, 0.35, 0.15), vec3(0.45, 0.5, 0.2), scatterRandom())
```

## Common Mistakes

- Expecting `objectsWithin` to see tiles that have not loaded: objects exist only where tiles are placed (near the
  camera, within `maximumDistanceMeters`). Query after `onTilePlaced` for the area.
- Querying a large radius every frame: it walks every object of every tile in reach on the main thread.
- One collider per object from tile events: a hidden parent tile and its children hold the same objects for a while.
  Key colliders by position, or build them from `objectsWithin` around the player.
- Keeping `ScatterObject.position` across a re-placement: listen to `onTileRemoved` and drop what you kept for that tile.
- Comparing `scale` with metres: it is the multiple of the geometry's size (the `scale` setting's value).
- Reading `scatterRandom` in a material used outside a scatter: it reads 0.5 there (no per-object attribute).

## Completion

- `objectsWithin(point, radius)` returns objects sorted by `distanceMeters`, all within the radius.
- `onTilePlaced` fires once per tile as it loads, and `onTileRemoved` once per tile as it goes; their stop functions work.
