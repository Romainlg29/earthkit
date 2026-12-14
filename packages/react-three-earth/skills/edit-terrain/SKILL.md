---
name: edit-terrain
description: >
  Use when an app changes the ground itself: flattening a runway, a building pad or a road into a hillside, raising
  or lowering land with a terraforming brush, or computing the edited heights off the main thread or on a server
  (TerrainEditSet, sampleEditedHeightMeters, Terrain.setTerrainEdits, <Terrain edits>).
metadata:
  purpose: 'Covers terrain edit sets, flatten and height-delta edits, how the tiles follow them, and the pure sampler shared with workers and servers.'
  type: core
  library: '@earthkit/globe'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/terrainEdits.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/tiles/terrainEditApplication.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/tiles/FlatMapPlugin.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/Terrain.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/react/Terrain.tsx'
---

# Edit terrain

Read `terrain-and-imagery-sources` first. Terrain edits change where the ground is, not how it looks: the loaded tiles
move their vertices on the CPU, so everything that reads the ground follows the edit. That covers drawing, raycasts
(`earth.camera.unproject`, pointer events, the controls), `terrain.sampleElevation`, markers clamped to the ground,
terrain shading (slope and elevation nodes) and the flat map. Tiles that load later take the edits on load.

## Setup

Edits live in a `TerrainEditSet`: one place, such as an airport or a building site, with a local east-north frame
around an origin, in metres. Its edits apply in order, each to the result of the ones before.

```tsx
import { TerrainEditSet } from '@earthkit/globe'
import { QuantizedMeshSource, Terrain } from '@earthkit/globe/react'
import { useMemo } from 'react'

export function Airfield({ runwayHeightMeters }: { runwayHeightMeters: number }) {
  // A stable array: a new one re-applies the edits.
  const edits = useMemo(
    () => [
      new TerrainEditSet({
        originLongitudeDegrees: 6.6345,
        originLatitudeDegrees: 45.3925,
        edits: [
          {
            type: 'flatten',
            ring: [[-30, -600], [30, -600], [30, 600], [-30, 600]],
            heightMeters: runwayHeightMeters,
            blendWidthMeters: 80,
          },
        ],
      }),
    ],
    [runwayHeightMeters],
  )
  return (
    <Terrain edits={edits}>
      <QuantizedMeshSource url="https://terrain.reearth.land/cesium-mesh/ellipsoid/" attribution="Terrain: Re:Earth Terrain" />
    </Terrain>
  )
}
```

Vanilla: `terrain.setTerrainEdits([editSet])`. Pass `[]` to put the source terrain back.

## Core Patterns

### Flatten a polygon

`{ type: 'flatten', ring, heightMeters, blendWidthMeters }`:

- **`ring`**: the polygon's corners as `[eastMeters, northMeters]`. It may be open or closed, in either orientation.
- **`heightMeters`**: the level inside the polygon and on its edges, in metres above the WGS84 ellipsoid (the terrain's own
  heights).
- **`blendWidthMeters`**: the band outside the polygon that eases back to the source terrain, with a smooth step
  (`1 − 3t² + 2t³`). Without a band (0), the edge is a cliff.

A flatten never overshoots its level or the source. To level a runway half cut, half fill, read the ground at its
middle first with `terrain.sampleElevation(longitudeRadians, latitudeRadians)`.

### Raise and lower with a brush

`{ type: 'heightDeltas', southWestEastMeters, southWestNorthMeters, spacingMeters, columns, rows, deltasMeters }` adds
height deltas on a regular grid, interpolated bilinearly:

- **`deltasMeters`**: `columns × rows` values, row by row from the south. They are stored as float32.
- **The outer ring of the grid must be 0**, so the stroke meets the untouched ground.

Every edit is checked for every vertex under the set, so a list that grows by one edit per stroke gets slower with each
stroke. Add the strokes into one grid over the work area instead, and make a new set from it after each stroke: the cost
stays flat however many strokes there are.

```ts
import type { TerrainEdit } from '@earthkit/globe'

/** The work area: a square of `2 × halfSideMeters` around the set's origin, on a 15 m grid. */
const spacingMeters = 15
const halfSideMeters = 2000
const side = Math.ceil((2 * halfSideMeters) / spacingMeters) + 1

/** Adds a round stroke of `heightMeters` (negative lowers), `(1 − r²)²` over `radiusMeters`; returns new deltas. */
export function addBrushStroke(deltasMeters: Float32Array, eastMeters: number, northMeters: number, radiusMeters: number, heightMeters: number): Float32Array {
  const next = Float32Array.from(deltasMeters)
  // Rows and columns 0 and side − 1 stay 0: the outer ring.
  for (let row = 1; row < side - 1; row++) {
    for (let column = 1; column < side - 1; column++) {
      const east = column * spacingMeters - halfSideMeters - eastMeters
      const north = row * spacingMeters - halfSideMeters - northMeters
      const radiusSquared = (east * east + north * north) / (radiusMeters * radiusMeters)
      if (radiusSquared < 1) next[row * side + column] = next[row * side + column]! + heightMeters * (1 - radiusSquared) ** 2
    }
  }
  return next
}

/** The edit to put after the others: every stroke so far. */
export function brushEdit(deltasMeters: Float32Array): TerrainEdit {
  return { type: 'heightDeltas', southWestEastMeters: -halfSideMeters, southWestNorthMeters: -halfSideMeters, spacingMeters, columns: side, rows: side, deltasMeters }
}
```

To place a stroke where the user taps, take the tap's position from `event.geographic`. That is a raycast, so it lands
on the edited ground. Turn it into the set's frame with `editSet.toLocal(longitudeRadians, latitudeRadians, target)`.

### Compute the same heights without three.js

`sampleEditedHeightMeters(sourceHeightMeters, editSets, longitudeRadians, latitudeRadians)` returns the edited height
from the source height at a position. `editSet.editedHeightMeters(sourceHeightMeters, eastMeters, northMeters)` does the
same in the set's own frame.

Neither imports three.js, so a worker or a Node server runs them as they are. Use this to price earthworks or check
slopes on a server.

**Matching another language bit for bit.** `editedHeightMeters` is plain IEEE double arithmetic in a fixed order, with no
transcendental function: a port gives the same bits from the same east and north. Turning longitude and latitude into
east and north (`toLocal`, the set's axes) uses `sin`, `cos` and `atan2`, which can differ in the last bit between
runtimes. A port that must match uses an fdlibm port for them (V8's maths is fdlibm; in Rust, the `libm` crate), or
works in local metres from the start.

**Which source height.** The drawn ground moves by the edits applied to the height the terrain draws. Where a
`raster-dem` source floors the seafloor at sea level (`flattenBelowSeaLevel`), the true depth
(`terrainElevationMeters`, the water mask) is edited too, by the same edits from the true depth: a flatten at 2 m over
50 m of water makes land at 2 m, and a blend band slopes smoothly from the seabed. A server that samples true depths
gets the same heights as `terrainElevationMeters`.

**The local frame.** A position maps to the frame through its point on the ellipsoid, at height 0, projected onto the
tangent plane at the origin. So east and north do not depend on the height.

## Common Mistakes

### Expecting sharper edges than the tiles have

Edits move the tiles' existing vertices; they add none. A flatten's edge, or a brush narrower than the triangles, is as
sharp as the mesh under it. A triangle reaching from the level into the blend band reads between the two, by decimetres
on coarse tiles. Give flattens a blend band, and put the polygon a little beyond what must be exactly level. Closer
tiles have smaller triangles.

### A new array on every render

`<Terrain edits={[editSet]}>` inline re-applies the edits to every tile they touch on every render. Keep the array in
state or `useMemo`.

### Large edit sets under a brush

Each change of `edits` re-edits, on the main thread, every loaded tile any edit set overlaps, not only the tiles under
the latest stroke. Its cost grows with the edits in the sets (each one is checked for every vertex under its
set), so accumulate strokes into one grid (see the brush above) rather than appending one edit per stroke. Keep each set to one place (an airport) and split far-apart places into separate sets, so a stroke
rebuilds one small set and only its tiles. The first edited tile also builds its shader variant once (the extra source
attributes change three's geometry key), a one-off cost on the first edit.

### Heights from imagery that does not follow

Draped `raster-dem` layers (hillshade, colour relief) are computed from the elevation tiles, not from the edited
vertices: a levelled runway still shows the old slope's shading. Shading from the terrain's own nodes does follow the
edits: `terrainSlopeDegrees`, `terrainElevationMeters`, `@earthkit/terrain-style` and the light on the vertex normals.

### Light seams across tile borders

Normals of moved vertices are rebuilt from each tile's own triangles. Where a blend band or a brush slope crosses a tile
border, the two tiles light the shared edge slightly differently. Level areas are unaffected; keep slopes in blend bands
gentle, or let the band end inside one tile, where it matters.

### A delta grid whose border is not zero

`TerrainEditSet` throws: `set the outer ring of deltasMeters to 0 so the edit meets the untouched terrain without a
cliff`. Leave one row and column of zeros around the stroke.

## Completion

- The edited area reads the expected height: `terrain.sampleElevation` at its middle returns the flatten's level.
- `earth.camera.unproject` of a point on the edit lands on the same height (within centimetres).
- `terrain.setTerrainEdits([])` puts the source heights back.
