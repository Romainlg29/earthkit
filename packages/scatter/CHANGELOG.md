# @earthkit/scatter

## 0.1.0-alpha.8

### Minor Changes

- de55d36: `ScatterDensityMap` reads a map's pixels from a canvas kept on the CPU (`willReadFrequently`), so loading a map no longer reads it back from the GPU in the frame: about 2 s less main-thread work for a map on a software renderer, a frame's stall on a GPU.
- 7160fe4: Spacing between scatters: `avoid` (an option, a `<Scatter>` prop and `setAvoid`) keeps a scatter's objects clear of other scatters' objects, `distanceMeters` apart footprint to footprint (each object's widest reach from its axis at its scale). A tile waits for the avoided scatter's tile, then the worker leaves out the candidates too close (a grid over the other's objects); a tile of the avoided scatter placed again places the avoiding one's again. Compared within a tile. Two scatters avoiding each other are rejected with the fix.
- 5341587: A scatter's objects compile their shader in the background the first time they draw, instead of stalling the frame: a scatter added at run time (a layer switched on) shows its objects once their shader is ready, as its tiles appear. Once drawn, a change of shader compiles at once, so objects on screen never disappear.
- ae3e1e1: Contact shadows: `contactShadowOpacity` (0, off), `contactShadowRadius` (1) and `contactShadowDistanceMeters` (300) draw a soft disc on the ground under each object, along the ground's normal there, so objects stand on the terrain instead of floating over it. One instanced draw per tile and variant near the camera; off, no mesh at all.
- 4ac6530: GPU culling: on WebGPU, `gpuCulling` (on by default) tests each object against the view and its own fade distance in one compute pass a frame, and the tiles draw only those left, with indirect draws from pooled per-variant buffers (the same draw calls, no vertices for off-screen objects). Skipped when neither the camera nor any tile changed. WebGL2, a GPU without `indirect-first-instance`, or `gpuCulling: false` keep culling by tile. `inspect().culling` says which way it runs.
- 9cf831c: Ground tint: `groundTint` (a CSS colour) and `groundTintOpacity` (0.6) tint the ground where a scatter's objects would stand, fading in from half of `maximumDistanceMeters` to all of it, so woods read as woods to the horizon. A terrain shading over the same procedural patches (their value noise and hash ported to TSL), slope and elevation limits and density; off with a density map, a surface, or on the flat map.
- 8c1003e: Impostors: the last of `levelsOfDetail` can be `impostor: true` (or bake options, or a shared `ScatterImpostor`), drawing each far object as one camera-facing quad from views baked from every direction above the ground (hemi-octahedral, 8 × 8 views of 128 px by default), the four nearest blended and reprojected, lit from baked normals, in each object's own frame. The bake compiles in the background; the level before stands in until it is done (`inspect().impostorsBaking`).
- 81b3331: Levels of detail: `levelsOfDetail` gives each geometry simpler versions (a geometry, and optionally a material) from a distance, each object switching at its own distance with a per-pixel dithered crossfade over `levelOfDetailCrossfade` (0.2 of the switch distance by default). A tile draws only the levels its distances reach, sharing the objects' attributes; `inspect().drawCalls` counts the draws.
- 2b15ce9: Reading objects back and a foliage preset: `scatter.objectsWithin(center, radiusMeters, limit?)` returns the placed objects near a world point, nearest first, with variant and scale; `onTilePlaced` and `onTileRemoved` tell when a tile's objects are placed or go; `scatterRandom(salt?)` is a per-object number from 0 to 1 for materials (0.5 in impostor bakes); `createFoliageMaterial` makes a matte leaf material with per-object colour variation and a darker base. New skill `scatter-objects`.
- 6fbcc69: Wind sway: `windSwayDegrees` (0, off), `windDirectionDegrees` (90) and `windSwayFrequencyHertz` (0.4) lean the objects downwind and sway them in gusts rolling across them, in the vertex shader behind a uniform branch (no cost at 0, nothing placed again). Objects come to rest before impostors take over. While on and swaying objects are drawn, the scatter asks for every frame.

### Patch Changes

- 780f095: GPU culling packs each tile's objects by distance band, nearest first, so each level of detail draws only its own objects and those crossfading into it: the full geometry no longer runs, collapsed, for every far object. In the scatter example from 180 m the conifers' full mesh runs for 449 objects instead of 8,070.

## 0.1.0-alpha.7

### Patch Changes

- 74a7cbb: Fixed objects placed on a `surface` with overlapping triangles (or `topmost` meshes) sometimes standing a little off the surface, where a triangle that just missed the point overwrote the weights of the one found. Placement also does less repeated trigonometry per candidate.
- 0a0dcd3: Scatter does less work on the main thread: tiles of a surface are no longer copied into an array every frame, disposing a tile builds its shared-attribute set once, and density maps hoist their per-pixel constants and visit each polygon vertex's row once.
- 2a68ff0: Placing objects on a tile is about 15% faster: the instances are sorted and grouped by variant with typed arrays and a counting sort, and the per-instance matrix and length maths no longer allocate. The placed objects are the same (up to last-bit rounding), and objects whose `variant` expression gives NaN now count as variant 0 instead of upsetting the variant groups.

## 0.1.0-alpha.6

## 0.1.0-alpha.5

## 0.1.0-alpha.4

## 0.1.0-alpha.3

## 0.1.0-alpha.2

## 0.1.0-alpha.1

### Minor Changes

- 3ba940f: Numbers per object for the material: the `attributes` setting names up to four expressions evaluated per object, which a material reads as floats with `scatterAttribute(name)` (instanced attributes named by `scatterAttributeName(name)`), for a colour per tree, an age or a wind phase.
- de49dec: Per-object control with MapLibre-style expressions: `scale`, `rotationDegrees`, `alignToSurface`, `tiltDegrees`, `tiltDirectionDegrees` and `heightOffsetMeters` take a number, a `[minimum, maximum]` random range or an expression over `elevation`, `slope`, `aspect`, `longitude`, `latitude`, `weight` and `random`, evaluated per object in the placement worker. Rotation 0 now turns each object's +z to the north (the heading was random with no setting); `['random', key]` ties settings together.
- 55a21b8: Scatter inside tagged map features: `ScatterFeatureMap` and `<ScatterFeatureSource>` weigh the polygons a MapLibre filter expression picks, from a map style's source (vector tiles, PMTiles or GeoJSON, read near the camera through the map's vector tile worker) or from the app's own GeoJSON, such as trees inside `landuse=forest`. `weight` per feature (a number or a function) and `outsideWeight` (0 inside and 1 outside keeps objects out of lakes). `densityMap` takes any `ScatterDensitySampler`.
- 39d8fdf: `density` takes an expression, evaluated per object, and expressions read numbers from the density map with `['get', name]`: `ScatterFeatureMap`'s new `properties` option (and `<ScatterFeatureSource properties>`) names the feature properties to read, such as a forest's canopy height or leaf type. `ScatterFeatureMap.sample` now resolves to `{ weights, properties }`; an app's own `ScatterDensitySampler` may return either that or the weights alone.
- c2f200c: No presets: `SCATTER_PRESETS`, `ScatterPresetName`, the `preset` option and `scatter.preset` are removed. Every placement rule is a setting the app passes, each with a default (the former `forest` values); `resolveScatterSettings(settings)` no longer takes a preset. For rocks, pass their rules yourself, such as `slopeDegrees: [12, 65]` and `alignToSurface: 1`.
- 6f4a9f2: Variants: `geometry` takes an array of geometries (and `material` one material or one per geometry), and the new `variant` setting picks one per object, as an expression giving its index (null, the default, picks at random). Variants share one placement, so they never stand on each other; each draws once per tile. `PlacementResult` gains `variantCounts` (objects are grouped by variant), and a tile holding no object has no mesh.

## 0.1.0-alpha.0

### Minor Changes

- 7e33c30: Scatter from the app's data: `<ScatterDensitySource>` inside `<Scatter>` (or `new ScatterDensityMap(options)` as `densityMap` / `scatter.setDensityMap`) weighs where objects stand, in place of the procedural patches, from one plate carrée image over `bounds` or raster XYZ tiles (`tiles: { url, zoom, minimumZoom }`), by a channel (`channel`, `lowValue`, `highValue`) or by land cover class colours (`colors`, `colorTolerance`). Each terrain tile reads it once before it is placed; slope, elevation and thinning still apply.
- 2737a70: New package `@earthkit/scatter`: the app's object (any `BufferGeometry`) scattered over the terrain as a plugin (`new Scatter({ geometry })`, `<Scatter>` from `@earthkit/scatter/react`). No data needed: placement follows procedural patches, slope and elevation, from presets of rules (`forest`, `woodland`, `boulders`); the package ships no objects. Objects are hashed from a seeded grid over the globe, so a place keeps the same ones at every zoom; each terrain tile places its own in a worker and draws them in one instanced call, culled with the tile, thinned with distance (`fullDensityDistanceMeters`, `maximumDistanceMeters`, `thinningCompensation`), and following the terrain's exaggeration.
- 20b4636: Scatter on any surface: the `surface` option (`<Scatter surface={object}>`, `scatter.setSurface`) places objects on the visible meshes of an `Object3D` (a model, photogrammetry, a 3D Tiles renderer's group) instead of the terrain. Each mesh places its own objects on the highest of its triangles at each point (roofs and the ground between, never walls), with slopes from its normals or faces and elevation above the ellipsoid; a mesh that moves is placed again, and scaled meshes keep objects' sizes in metres.
