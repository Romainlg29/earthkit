# @earthkit/scatter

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
