---
name: scatter
description: >
  Use when an earthkit globe needs many copies of an object standing on the terrain: forests and woods, trees,
  rocks and boulders, bushes, huts or any instanced geometry placed by rules (slope, elevation, patches) with no data,
  or from the app's data (a forest mask or land cover, as one image over bounds or raster tiles, ScatterDensitySource;
  or inside map features picked by a MapLibre filter, such as polygons tagged landuse=forest in vector tiles, PMTiles or
  GeoJSON, ScatterFeatureSource),
  on the terrain or on the app's own meshes (a model, photogrammetry, a 3D Tiles group: the surface option),
  each object's scale, heading, tilt and height set by MapLibre-style expressions over elevation, slope, aspect and
  random numbers, the same objects at every zoom and load (seed), kept clear of another scatter's (avoid), thinned with
  distance for a steady frame rate, culled with the terrain tiles, following its exaggeration, lit by the atmosphere.
  The package ships no objects: the app passes its geometry and material.
metadata:
  purpose: 'Documents @earthkit/scatter: the Scatter plugin and <Scatter> component, its settings, how it places objects (a seeded block hierarchy over the globe, in a worker) and how it thins and draws them.'
  type: framework
  framework: 'react'
  library: '@earthkit/scatter'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/scatter/src/Scatter.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/placement.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/placementTask.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/expression.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/ScatterDensityMap.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/ScatterFeatureMap.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/react/index.tsx'
requires:
  - '@earthkit/globe#getting-started'
---

# Scatter

Read `@earthkit/globe#getting-started` first. `@earthkit/scatter` scatters your object (a `BufferGeometry`, standing on
y = 0 with +y up, in metres) over the terrain, as a plugin. It ships no objects: the geometry, and the material if you
want one, are always the app's. Where they stand needs no data: procedural patches, the ground's slope and elevation
decide it, by rules the app sets (`slopeDegrees`, `density`, `spacingMeters`…); each has a default. There are no presets:
the app chooses every rule for its own objects.

How it works, in short:

- **Placement.** The globe is cut into cells of `spacingMeters`; each can hold one object at a random point. Cells are
  grouped into blocks of 2 × 2, 4 × 4… that each choose one cell, so a cell has a level (the biggest block that chose it).
  Everything is hashed from the cell and `seed`: a place keeps the same objects at every zoom, on every load.
- **Per terrain tile, in a worker.** Each terrain tile within `maximumDistanceMeters` places its objects in the
  package's worker, one worker shared by every scatter (copies of the tile mesh's attributes go over; matrices come back).
  A coarse tile walks only coarse blocks, so its cost stays bounded: it keeps at most `maximumInstancesPerTile` objects.
- **Drawing.** One instanced draw per tile, culled with the tile. Out to `fullDensityDistanceMeters` every object shows;
  beyond, four times fewer per doubling of the distance (constant density on screen), each fading out at its own
  distance and growing by `thinningCompensation` so woods still read as woods. Simpler levels of detail from afar:
  the `scatter-rendering` skill.

## Setup

```sh
pnpm add @earthkit/scatter @earthkit/globe three@0.187.0
```

```tsx
import { Atmosphere, Earth, EarthProvider, QuantizedMeshSource, Terrain, RenderPipeline } from '@earthkit/globe/react'
import { Scatter } from '@earthkit/scatter/react'
import { ConeGeometry } from 'three'
import { MeshStandardNodeMaterial } from 'three/webgpu'

// Made once, outside render: a new geometry or material makes a new plugin.
const treeGeometry = new ConeGeometry(2, 8, 6).translate(0, 4, 0)
const treeMaterial = new MeshStandardNodeMaterial({ color: '#2d5a32', roughness: 0.9 })

export function App() {
  return (
    <EarthProvider>
      <Canvas>
        <Earth>
          <Terrain>
            <QuantizedMeshSource url="https://example.com/terrain/" />
          </Terrain>
          <RenderPipeline><Atmosphere /></RenderPipeline>
          <Scatter name="trees" geometry={treeGeometry} material={treeMaterial} />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

Vanilla:

```ts
import type { Earth } from '@earthkit/globe'
import { Scatter } from '@earthkit/scatter'
import { ConeGeometry } from 'three'

declare const earth: Earth
const trees = new Scatter({ geometry: new ConeGeometry(2, 8, 6).translate(0, 4, 0), density: 0.9 })
earth.addPlugin(trees)
trees.setSettings({ density: 0.5 }) // placement rules place the tiles again; distances apply at once
console.log(trees.inspect()) // tiles, tilesDrawn, tilesPending, instances, instancesDrawn, placement
```

## Core Patterns

### Settings

| Setting | Meaning | Default |
| --- | --- | --- |
| `spacingMeters` | grid cell size: at most one object per cell | 7 |
| `density` | share of cells inside patches that hold an object (0 to 1, or an expression) | 0.75 |
| `patchCoverage` | about the share of ground in patches (1 everywhere) | 0.5 |
| `patchSizeMeters` | about how wide patches are | 700 |
| `slopeDegrees` | [minimum, maximum] slope, soft edge of ±2.5° | [0, 35] |
| `elevationMeters` | [minimum, maximum] above the ellipsoid; a minimum over 0 keeps out of the sea | [1, 2200] |
| `scale` | each object's scale, below 0 as 0 (expression) | [0.7, 1.3] |
| `rotationDegrees` | each object's heading, clockwise from north: 0 turns its +z north (expression) | [0, 360] |
| `alignToSurface` | 0 upright (trees), 1 tilted with the ground (rocks), clamped to 0 to 1 (expression) | 0 |
| `tiltDegrees` | how far each object leans past `alignToSurface` (expression) | 0 |
| `tiltDirectionDegrees` | which way it leans, clockwise from north (expression) | [0, 360] |
| `heightOffsetMeters` | raises each object along the vertical; below 0 sinks it (expression) | 0 |
| `variant` | which geometry each object is, when `geometry` is an array: its index (expression); null picks at random | null |
| `attributes` | numbers per object for the material, by name, each an expression (at most 4) | {} |
| `seed` | changes every random choice | 1 |
| `fullDensityDistanceMeters` | every object shows within it | 400 |
| `maximumDistanceMeters` | nothing beyond it | 6000 |
| `thinningCompensation` | growth of thinned objects with distance (0 none, 1 keeps ground cover) | 0.5 |

The defaults suit trees about 10 m high. Settings left out of `setSettings` go back to their defaults. Changing `spacingMeters`, `density`, the patches, slope,
elevation, seed or any object setting places every tile again; the three distances are uniforms.

### Per-object expressions

The six object settings and `density` take a MapLibre-style expression evaluated per object in the placement worker (plain JSON, no
callback): a number, a `[minimum, maximum]` range picked at random per object, or an operator array. It reads the place
of each object:

| Input | Value |
| --- | --- |
| `['elevation']` | metres above the ellipsoid |
| `['slope']` | degrees, 0 flat to 90 |
| `['aspect']` | the compass direction the ground faces downhill, 0 to 360 (0 on flat ground) |
| `['longitude']`, `['latitude']` | degrees |
| `['weight']` | the density map's weight there, 0 to 1 (the procedural patches' without a map) |
| `['random']` | 0 to 1, fixed per object, different for each setting |
| `['random', key]` | 0 to 1, the same in every setting with the same whole-number key |
| `['get', name]` | a number the density map gives there: a map feature's property (`properties` below); 0 elsewhere |

Operators: `+ - * / % ^ min max abs sqrt sin cos floor ceil round ln`, `< <= > >= == !=`, `all any !`, `case`,
`match`, `step`, `interpolate` (`['linear']` or `['exponential', base]`), as in MapLibre. A result that is not a finite
number places as 0.

```ts
import type { ScatterSettings } from '@earthkit/scatter'

const pines: Partial<ScatterSettings> = {
  // Smaller higher up, still varied per tree.
  scale: ['*', ['interpolate', ['linear'], ['elevation'], 500, 1.2, 2000, 0.6], [0.8, 1.2]],
  // Leaning a little downhill on steep ground.
  tiltDegrees: ['interpolate', ['linear'], ['slope'], 10, 0, 40, 8],
  tiltDirectionDegrees: ['aspect'],
}

const boulders: Partial<ScatterSettings> = {
  // The bigger the boulder, the deeper it sits: both read the same random number (key 1).
  scale: ['+', 0.5, ['*', 1.7, ['random', 1]]],
  heightOffsetMeters: ['*', -0.4, ['random', 1]],
  alignToSurface: 1,
  // Facing the way the ground falls.
  rotationDegrees: ['aspect'],
}
```

An expression is checked when it is set: a mistake throws an error naming the setting, the place in the expression and
what it takes (starting `Scatter: `). In React, pass it as a prop (`scale={['*', 2, ['random']]}`); a new array with the
same content does not place again.

### Several kinds of objects

One `Scatter` per geometry, each with its own `name` (plugin names are unique on an earth) and its own `seed`. To keep
one kind clear of another (no rock under a tree), give it `avoid`: its tiles wait for the other's, then leave out the
objects closer than `distanceMeters` to the other's, footprint to footprint (each object's widest reach from its axis,
at its scale). Only one of two scatters avoids the other; compared within a tile, not across a tile's edge. Outside
React, `rocks.setAvoid([{ scatter: spruces, distanceMeters: 1 }])` (the same entries change nothing). A tile does not
wait on an avoided scatter that stopped visiting it or whose density map fails to read.

```tsx no-check
const [spruces, setSpruces] = useState<ScatterPlugin | null>(null)
<Scatter ref={setSpruces} name="spruce" geometry={spruce} material={leaves} seed={1} />
{/* Boulders: steep ground only, tilted with it, seen up close, never under a spruce. */}
<Scatter name="rocks" geometry={rock} material={stone} spacingMeters={12} density={0.35} slopeDegrees={[12, 65]} alignToSurface={1} maximumDistanceMeters={1500} seed={3} avoid={spruces ? [{ scatter: spruces, distanceMeters: 1 }] : []} />
```

### Variants

Pass several geometries, the variants (a few kinds of tree, slabs and boulders), and `variant` picks one per object: an
expression giving its index, rounded down and clamped to the geometries. Left out (null), each is as likely. They share
placement (one set of objects, then split), so they never stand on each other; each variant draws once per tile.

```tsx
import { Scatter } from '@earthkit/scatter/react'
import { ConeGeometry, DodecahedronGeometry, IcosahedronGeometry } from 'three'
import { MeshStandardNodeMaterial } from 'three/webgpu'

// Created once, outside the component: a new array makes a new plugin.
const rocks = [new DodecahedronGeometry(1.2).scale(1.5, 0.45, 1.2).translate(0, 0.3, 0), new IcosahedronGeometry(1.5).translate(0, 1, 0)]
const trees = [new ConeGeometry(2, 9, 6).translate(0, 4.5, 0), new ConeGeometry(3, 6, 7).translate(0, 3, 0)]
const needles = new MeshStandardNodeMaterial({ color: '#2d5a27' })
const leaves = new MeshStandardNodeMaterial({ color: '#4f8a3a' })

export function Ground() {
  return (
    <>
      {/* Slabs on gentler slopes, boulders steeper. */}
      <Scatter name="rocks" geometry={rocks} slopeDegrees={[12, 65]} alignToSurface={1} variant={['step', ['slope'], 0, 35, 1]} seed={3} />
      {/* One material per geometry; conifers 40 % at 300 m up to 90 % at 1200 m, broadleaves the rest. */}
      <Scatter
        name="trees"
        geometry={trees}
        material={[needles, leaves]}
        variant={['case', ['<', ['random'], ['interpolate', ['linear'], ['elevation'], 300, 0.4, 1200, 0.9]], 0, 1]}
      />
    </>
  )
}
```

- `material` is one material for every geometry, or an array with one per geometry (`scatter.materials` holds the clones).
- `['step', ['random'], 0, 0.7, 1]` weighs the pick (70 % the first); `['get', name]` picks from map feature properties.

### Materials

Pass a node material (`MeshStandardNodeMaterial` from `three/webgpu`): it is cloned, lit by the atmosphere like the
terrain. Its `positionNode` is kept and the scatter applies its fade after it, but three runs it after instancing:
`positionLocal` there is in the terrain tile's frame (axes along the globe, not the object). For wind, prefer the built-in
sway (`windSwayDegrees`, `scatter-rendering`); for your own, read `positionGeometry` and keep the offset small.

Numbers per object for the material: `attributes` names up to four expressions, evaluated per object where it is placed,
and the material reads each as a float with `scatterAttribute(name)` (the instanced attribute `scatterHue` for `hue`):

```ts
import { Scatter, scatterAttribute } from '@earthkit/scatter'
import { ConeGeometry } from 'three'
import { color, mix, vertexColor } from 'three/tsl'
import { MeshStandardNodeMaterial } from 'three/webgpu'

const leaves = new MeshStandardNodeMaterial({ roughness: 0.9 })
// Each tree's own autumn, more of it higher up.
leaves.colorNode = mix(vertexColor(), color('#c8792a'), scatterAttribute('autumn'))
const trees = new Scatter({
  geometry: new ConeGeometry(3, 8, 7).translate(0, 4, 0),
  material: leaves,
  attributes: { autumn: ['*', [0, 0.6], ['interpolate', ['linear'], ['elevation'], 400, 0.3, 1500, 1]] },
})
```

Each attribute is one more vertex buffer (see below). A material reading `scatterAttribute(name)` needs a scatter giving
that name: share it only between scatters that all do.

Geometries with many attributes (position, normal, uv, uv1, tangent, color…) cost more: three shares one shader across
tiles only while the geometry's attributes plus the instance buffers stay within 8. Drop the attributes your material
does not read. Without one, a matte
`MeshStandardNodeMaterial` reads the geometry's vertex colours when it has a `color` attribute.

### Placing from the app's data

Procedural patches need no data. To place objects where the app's data says (a forest mask, land cover classes), put a
`<ScatterDensitySource>` inside the `<Scatter>`: its weights, 0 to 1, multiply `density` in place of the patches
(`patchCoverage` and `patchSizeMeters` then do nothing). Slope, elevation and the thinning with distance still apply.
Each terrain tile reads it once, on a 128 × 128 grid over its region, before it is placed.

```tsx
import { Scatter, ScatterDensitySource } from '@earthkit/scatter/react'
import { ConeGeometry } from 'three'

const tree = new ConeGeometry(2, 8, 6).translate(0, 4, 0)

export function Woods() {
  return (
    <>
      {/* One image in plate carrée over bounds (degrees), white where trees stand. */}
      <Scatter name="trees" geometry={tree}>
        <ScatterDensitySource url="/forest-mask.png" bounds={{ west: 5.9, south: 45.8, east: 10.5, north: 47.8 }} />
      </Scatter>
      {/* Raster tiles (XYZ, Web Mercator) weighed by class colour, such as a land cover map. */}
      <Scatter name="conifers" geometry={tree} density={1} seed={5}>
        <ScatterDensitySource
          tiles={{ url: 'https://example.com/landcover/{z}/{x}/{y}.png', zoom: 13, minimumZoom: 9 }}
          colors={{ '#006400': 1, '#4c7300': 0.6 }}
        />
      </Scatter>
    </>
  )
}
```

- Weigh by a `channel` (`'luminance'` by default, or `'red'`, `'green'`, `'blue'`, `'alpha'`) mapped from `lowValue`
  (none) to `highValue` (full), or by class `colors` (hex keys, weights 0 to 1, matched within `colorTolerance`, every
  other colour 0). Colour channels read a semi-transparent pixel as over black.
- Tiles are read at `zoom` near the camera; a far terrain tile that would cover more than 16 of them reads a coarser
  level, down to `minimumZoom` (default 4 levels below `zoom`; the server must serve those levels). `{-y}` counts rows
  from the south (TMS).
- Where the map has no data (outside `bounds`, past ±85° on tiles, or an image that failed) the weight is
  `outsideWeight` (default 0); a failed load warns once and is tried again after 30 s.
- `bounds` stay within ±180° of longitude: split an image across the antimeridian into two scatters.
- Each `<ScatterDensitySource>` makes its own map. For several scatters on the same data, create one
  `ScatterDensityMap` (once, `useMemo`) and pass it as their `densityMap` prop, so each image is fetched once.
- Use PNG or WebP for classes (JPEG blurs colours), and serve images from another origin with CORS headers.

Vanilla: `new ScatterDensityMap(options)` passed as `densityMap` or to `scatter.setDensityMap(map)` (null goes back to the
patches). Both place every tile again. The scatter does not dispose the map: call `map.dispose()` once no scatter uses
it (a disposed map throws when read).

```ts
import { Scatter, ScatterDensityMap } from '@earthkit/scatter'
import { ConeGeometry } from 'three'

const mask = new ScatterDensityMap({ url: '/forest-mask.png', bounds: { west: 5.9, south: 45.8, east: 10.5, north: 47.8 } })
const trees = new Scatter({ geometry: new ConeGeometry(2, 8, 6).translate(0, 4, 0), densityMap: mask })
trees.setDensityMap(null)
mask.dispose()
```

### Inside tagged map features

To scatter inside features of a map (trees in the polygons tagged `landuse=forest`, rocks in `natural=scree`), pick them
with a MapLibre filter expression: from a source of a map style (vector tiles, PMTiles, GeoJSON) or from the app's own
GeoJSON. Their `weight` multiplies `density` in place of the patches, as a density map does.

```tsx
import type { MapStyleSource as MapStyleSourceImpl } from '@earthkit/globe'
import { Imagery, MapStyleSource } from '@earthkit/globe/react'
import { Scatter, ScatterFeatureSource } from '@earthkit/scatter/react'
import { useMemo, useState } from 'react'
import { ConeGeometry, DodecahedronGeometry } from 'three'

const tree = new ConeGeometry(2, 8, 6).translate(0, 4, 0)
const rock = new DodecahedronGeometry(1.5)
const forestFilter = ['==', ['get', 'class'], 'wood']
const lakes = { type: 'FeatureCollection' as const, features: [] }

export function TreesInForests({ styleUrl }: { styleUrl: string }) {
  const [mapStyleSource, setMapStyleSource] = useState<MapStyleSourceImpl | null>(null)
  const source = useMemo(() => (mapStyleSource === null ? undefined : { mapStyleSource, sourceId: 'openmaptiles', sourceLayer: 'landcover' }), [mapStyleSource])
  return (
    <>
      <Imagery>
        <MapStyleSource ref={setMapStyleSource} url={styleUrl} />
      </Imagery>
      <Scatter name="trees" geometry={tree}>
        {source !== undefined ? <ScatterFeatureSource source={source} filter={forestFilter} /> : null}
      </Scatter>
      {/* The app's GeoJSON, weight 0 inside and 1 outside: everywhere but the lakes. */}
      <Scatter name="rocks" geometry={rock} spacingMeters={12} slopeDegrees={[12, 65]} alignToSurface={1}>
        <ScatterFeatureSource data={lakes} weight={0} outsideWeight={1} />
      </Scatter>
    </>
  )
}
```

- `source` reads the style source's tiles over each terrain tile near the camera through the map's vector tile worker
  (`querySourceFeatures` with `bounds`), at `maximumZoom` (default 14, clamped to the source's range) or coarser for
  wide tiles far away. The `MapStyleSource` must be used by an `<Imagery>`, and a style layer must read the source (for
  a source added only for the scatter, one with `layout: { visibility: 'none' }`). A reading that fails (the style still
  loading, the source not there yet, no answer within 15 s) warns once and the tile is read again every 3 s.
- `data` is GeoJSON (a FeatureCollection, a Feature or a geometry) filtered once (with `createFeatureFilter` from
  `@earthkit/globe`). Keep it stable (`useMemo`): a new object makes a new map.
- Only polygons hold objects (Polygon, MultiPolygon, holes left out); points and lines are ignored.
- `weight` is 0 to 1, or a function of the feature (`feature => (feature.properties?.class === 'wood' ? 1 : 0.4)`);
  where features overlap the highest weighs; cells covered by none take `outsideWeight` (default 0).
- The filter is a MapLibre expression, legacy syntax too (`['in', 'class', 'wood', 'forest']`).

#### Feature properties in expressions

`properties` names numbers to read from each picked feature, for the scatter's expressions as `['get', name]`: a
property's name (its value as a number, 0 when not a number), or a function of the feature for strings and anything
else. Where features overlap, the one weighing most gives them; outside every feature they are 0.

```tsx
import { Scatter, ScatterFeatureSource, type ScatterFeatureSourceProps } from '@earthkit/scatter/react'
import { ConeGeometry } from 'three'

const tree = new ConeGeometry(2, 8, 6).translate(0, 4, 0)
// Defined once, outside the component: a new function each render makes a new map.
const properties: ScatterFeatureSourceProps['properties'] = {
  heightMeters: 'height',
  broadleaf: feature => (feature.properties?.leaf_type === 'broadleaved' ? 1 : 0),
}

export function Woods({ forests }: { forests: ScatterFeatureSourceProps['data'] }) {
  return (
    <Scatter
      name="trees"
      geometry={tree}
      // Denser in broadleaf woods; each tree as tall as the wood's tagged height (the cone is 8 m).
      density={['case', ['==', ['get', 'broadleaf'], 1], 0.9, 0.5]}
      scale={['*', ['/', ['max', ['get', 'heightMeters'], 8], 8], [0.85, 1.15]]}
    >
      {forests !== undefined ? <ScatterFeatureSource data={forests} filter={['==', ['get', 'landuse'], 'forest']} properties={properties} /> : null}
    </Scatter>
  )
}
```

- A `density` expression is tested once the ground under the object is known, so a tile walks every candidate (a number
  is tested first, more cheaply), and a tile is sized as if the density were 1.
- An app's own `ScatterDensitySampler` gives numbers for `['get', name]` by returning `{ weights, properties }` from
  `sample` (each a `Float32Array` on the same grid) instead of the weights alone.

Vanilla: `new ScatterFeatureMap({ source | data, filter, weight, outsideWeight, properties })` passed as `densityMap` or to
`scatter.setDensityMap(map)`; any object with `sample(region, size)` works there too (`ScatterDensitySampler`).

### Scattering on your own meshes

Objects stand on the terrain by default. Pass `surface`, any `Object3D`, to place them on its visible meshes instead:
a model, a photogrammetry mesh, a 3D Tiles renderer's group. No terrain is needed.

```tsx
import type { Earth } from '@earthkit/globe'
import { Scatter } from '@earthkit/scatter/react'
import { useEffect, useState } from 'react'
import { BoxGeometry, ConeGeometry, Mesh, type Object3D } from 'three'
import { MeshStandardNodeMaterial } from 'three/webgpu'

const tree = new ConeGeometry(2, 8, 6).translate(0, 4, 0)

export function TreesOnAModel({ earth }: { earth: Earth }) {
  const [surface, setSurface] = useState<Object3D | null>(null)
  useEffect(() => {
    // A model held in place on the globe: x east, y north, z up, in metres.
    const anchor = earth.createGeographicAnchor({ longitudeDegrees: 8.1, latitudeDegrees: 47.9, heightMeters: 900 })
    anchor.add(new Mesh(new BoxGeometry(600, 600, 30).translate(0, 0, 15), new MeshStandardNodeMaterial()))
    earth.add(anchor)
    setSurface(anchor)
    return () => {
      earth.remove(anchor)
      anchor.dispose()
    }
  }, [earth])
  return <Scatter name="trees" geometry={tree} patchCoverage={1} surface={surface} />
}
```

- Each mesh places its own objects over its own area, on the highest of its triangles at each point: on roofs and on
  the ground between them, never on walls or under an overhang, when they are one geometry. Separate meshes that
  overlap (a roof mesh over a ground mesh) each place theirs, so objects double up there: merge them, or scatter on
  one mesh per area (a 3D Tiles renderer with replace refinement shows one level per place).
- Slopes come from the mesh's normals (or its faces); elevation is measured above the ellipsoid, so `elevationMeters`
  works as on the terrain. The terrain's exaggeration does not apply.
- A mesh that moves, or gets another geometry, is placed again: keep surfaces still. A `GeographicAnchor` holds a model
  in place. A scaled mesh is fine, even unevenly: objects stay upright and keep their size in metres. A mesh taken off
  the surface (or hidden, or unloaded) drops its objects at once. Surface meshes out of view draw nothing.
- `scatter.setSurface(object)` in vanilla, null to go back to the terrain. Both place everything again.

### Bundlers and workers

The worker starts with `new Worker(new URL(…, import.meta.url))`, which Vite, webpack 5 and Rollup follow. Otherwise pass
`createWorker` (a factory for your bundler's worker), or `createWorker: null` to place on the main thread, a tile per
frame. If the worker fails to load, each scatter warns once and falls back to the main thread (`inspect().placement`).

## Common Mistakes

- Leaving out `geometry`: it is required (`Scatter: geometry is required`), the package has no built-in objects.
- A geometry centred on its middle: objects sink half into the ground. Translate it so its base sits on y = 0.
- New geometries or materials on each render (`<Scatter geometry={new ConeGeometry()} />`): each makes a new plugin
  that places everything again. Create them once.
- A classic material (`MeshStandardMaterial`): rejected, use the node material of the same name from `three/webgpu`.
- Two scatters with the same name: the second is refused by the earth. Name each.
- Expecting objects on the flat map: they are hidden there (the terrain is laid flat in its shader, the objects are not yet).
- A `surface` that holds the whole scene: every mesh in it is scattered on, markers and models alike (terrain tiles
  are left out). Pass the group of the meshes you mean, and a second scatter without `surface` for the terrain.
- A `<ScatterFeatureSource source>` on a source no style layer reads, or a `MapStyleSource` in no `<Imagery>`: nothing is
  placed, and a warning says which (add a hidden layer reading the source, or the `<Imagery>`).
- Expecting `patchCoverage` to thin woods placed from a density map: the map replaces the patches; lower `density`, or
  the map's weights (`highValue`, `colors`).
- A `colors` map read from a JPEG, or a tile server without CORS: nothing matches or nothing loads (a warning names the
  URL), and the scatter places nothing there.
- A per-object callback (`scale: (place) => …`): settings run in a worker, so they take expressions, not functions.
- `['get', name]` with no `properties` of that name on the feature map (or with a raster `ScatterDensityMap`): it reads
  0 everywhere, so a `density` of `['get', name]` places nothing. Name it in `<ScatterFeatureSource properties>`.
- Two scatters for two kinds of the same object (two trees) with the same rules: their objects stand on each other. Pass
  both geometries to one scatter and pick with `variant`.
- Two scatters avoiding each other: rejected (they would wait for each other). Keep `avoid` on the one placed around
  the other (rocks around trees).
- More than four `attributes`, a name not starting with a lower-case letter or holding other than letters and digits,
  or the name `instance` (the scatter's own): rejected with the fix. Pack several values
  into one expression when the material can unpack them.
- A new geometry array on each render (`geometry={[a, b]}` inline): each makes a new plugin. Create the array once.
- Reaching for `['random']` in two settings to tie them (a bigger rock also deeper): each setting draws its own number.
  Use `['random', key]` with the same key in both.
- A tiny `spacingMeters` over a huge `maximumDistanceMeters`: tiles cap at `maximumInstancesPerTile` (16384) and thin, so
  raise `fullDensityDistanceMeters` rather than shrinking the spacing to fill the distance.

## Completion

- `scatter.inspect().instances` is above 0 once tiles near the camera loaded, and `tilesPending` returns to 0.
- With a density source, objects stand only where the map weighs them; `scatter.densityMap` is set.
- With a feature source, objects stand only inside the picked polygons; no warning `ScatterFeatureMap: could not read`.
- Object settings set as expressions throw no error on `setSettings`, and objects turn, scale and lean as the
  expressions say (rotation 0 faces north).
- `inspect().placement` is `'worker'` (otherwise check the console warning and `createWorker`).
- `earth.inspect().plugins[name]` shows the same, and no warning about the plugin's per-frame time.
