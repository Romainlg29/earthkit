# @earthkit/scatter

## 0.1.0-beta.10

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.9

### Patch Changes

- The far-object impostors take the atmosphere's light per pixel: their own varyings leave too few interpolants for the per-vertex light, whose pipelines failed to compile on WebGPU. ([#517](https://github.com/Romainlg29/earthkit/pull/517))
- Scattered objects take several times less memory on the page with GPU culling, and about a quarter less on the GPU: the page keeps one packed copy of each object, what the culling writes is on the GPU alone, and impostors read their axes from 16 bytes instead of 48. ([#540](https://github.com/Romainlg29/earthkit/pull/540))

## 0.1.0-beta.8

### Patch Changes

- Less garbage on every frame over cities, labels, boats and scattered objects: terrain height reads, label collisions, the choice of building tiles, the check of what casts shadows, boat spray, wave probes, the ground kept under physics bodies and the GPU culling of scattered objects keep their numbers and lists from one frame to the next. ([#473](https://github.com/Romainlg29/earthkit/pull/473))

## 0.1.0-beta.7

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.6

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.5

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.4

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.3

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.2

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.1

### Minor Changes

- Grass and meadows: `<Grass>` (`@earthkit/scatter/react`) and the `Grass` plugin (`@earthkit/scatter/grass`) draw wind-blown blades around the camera and shade the ground past them as the same meadow, with no model and no data. `<ScatterFeatureSource>` and `<ScatterDensitySource>` work inside `<Grass>` too. ([#415](https://github.com/Romainlg29/earthkit/pull/415))
- Terrain edits: `TerrainEditSet` describes ground flattened inside a polygon, with a blend band, or raised and lowered by a
  grid of height deltas, in a local east-north frame. `Terrain.setTerrainEdits` and `<Terrain edits>` move the vertices of
  the loaded tiles they touch, so drawing, raycasts, `sampleElevation`, markers, terrain shading and the flat map all follow
  the edited ground, and `@earthkit/scatter` places its objects again on the tiles that moved. `sampleEditedHeightMeters` computes the same heights without three.js, for workers and servers. New
  skill: `edit-terrain`. ([#411](https://github.com/Romainlg29/earthkit/pull/411))

### Patch Changes

- One conversion from Earth-centred positions to latitude, longitude and height, about 2.5 times faster, shared by the terrain, the labels, drawing and the camera controllers; square roots instead of `Math.hypot` in per-frame code. ([#414](https://github.com/Romainlg29/earthkit/pull/414))
- The package includes its `CHANGELOG.md`. ([#428](https://github.com/Romainlg29/earthkit/pull/428))
- A `ScatterImpostor` takes 11 MB instead of 25 MB at the defaults: its colour atlas is 8-bit sRGB instead of half float, and its bake's depth buffers go once it is baked. ([#409](https://github.com/Romainlg29/earthkit/pull/409))

## 0.1.0-beta.0

### Minor Changes

- 6cac5d5: `<CloudShadows />` replaces the `shadows` prop of `<Clouds>`, and `<ScatterGroundTint>`, `<ScatterContactShadow>` and `<ScatterWindSway>` replace the ground tint, contact shadow and wind sway props of `<Scatter>`: each feature is on while its child is mounted.
- de55d36: `ScatterDensityMap` reads a map's pixels from a canvas kept on the CPU (`willReadFrequently`), so loading a map no longer reads it back from the GPU in the frame: about 2 s less main-thread work for a map on a software renderer, a frame's stall on a GPU.
- bf8e76d: Exports by subpath: `@earthkit/globe` keeps the everyday API and the rest moves to `/nodes`, `/rendering`, `/plugin`, `/atmosphere`, `/tiles`, `/vector` and `/geodesy`; `@earthkit/water/physics` and `/nodes`, `@earthkit/draw/geometry`, `@earthkit/boats/hull` and `@earthkit/scatter/placement` hold the rest of the plugin packages' names, and the root no longer re-exports them
- 7160fe4: Spacing between scatters: `avoid` (an option, a `<Scatter>` prop and `setAvoid`) keeps a scatter's objects clear of other scatters' objects, `distanceMeters` apart footprint to footprint (each object's widest reach from its axis at its scale). A tile waits for the avoided scatter's tile, then the worker leaves out the candidates too close (a grid over the other's objects); a tile of the avoided scatter placed again places the avoiding one's again. Compared within a tile. Two scatters avoiding each other are rejected with the fix.
- 5341587: A scatter's objects compile their shader in the background the first time they draw, instead of stalling the frame: a scatter added at run time (a layer switched on) shows its objects once their shader is ready, as its tiles appear. Once drawn, a change of shader compiles at once, so objects on screen never disappear.
- ae3e1e1: Contact shadows: `contactShadowOpacity` (0, off), `contactShadowRadius` (1) and `contactShadowDistanceMeters` (300) draw a soft disc on the ground under each object, along the ground's normal there, so objects stand on the terrain instead of floating over it. One instanced draw per tile and variant near the camera; off, no mesh at all.
- 4ac6530: GPU culling: on WebGPU, `gpuCulling` (on by default) tests each object against the view and its own fade distance in one compute pass a frame, and the tiles draw only those left, with indirect draws from pooled per-variant buffers (the same draw calls, no vertices for off-screen objects). Skipped when neither the camera nor any tile changed. WebGL2, a GPU without `indirect-first-instance`, or `gpuCulling: false` keep culling by tile. `inspect().culling` says which way it runs.
- 9cf831c: Ground tint: `groundTint` (a CSS colour) and `groundTintOpacity` (0.6) tint the ground where a scatter's objects would stand, fading in from half of `maximumDistanceMeters` to all of it, so woods read as woods to the horizon. A terrain shading over the same procedural patches (their value noise and hash ported to TSL), slope and elevation limits and density; off with a density map, a surface, or on the flat map.
- 8c1003e: Impostors: the last of `levelsOfDetail` can be `impostor: true` (or bake options, or a shared `ScatterImpostor`), drawing each far object as one camera-facing quad from views baked from every direction above the ground (hemi-octahedral, 8 × 8 views of 128 px by default), the four nearest blended and reprojected, lit from baked normals, in each object's own frame. The bake compiles in the background; the level before stands in until it is done (`inspect().impostorsBaking`).
- 81b3331: Levels of detail: `levelsOfDetail` gives each geometry simpler versions (a geometry, and optionally a material) from a distance, each object switching at its own distance with a per-pixel dithered crossfade over `levelOfDetailCrossfade` (0.2 of the switch distance by default). A tile draws only the levels its distances reach, sharing the objects' attributes; `inspect().drawCalls` counts the draws.
- 2b15ce9: Reading objects back and a foliage preset: `scatter.objectsWithin(center, radiusMeters, limit?)` returns the placed objects near a world point, nearest first, with variant and scale; `onTilePlaced` and `onTileRemoved` tell when a tile's objects are placed or go; `scatterRandom(salt?)` is a per-object number from 0 to 1 for materials (0.5 in impostor bakes); `createFoliageMaterial` makes a matte leaf material with per-object colour variation and a darker base. New skill `scatter-objects`.
- 6fbcc69: Wind sway: `windSwayDegrees` (0, off), `windDirectionDegrees` (90) and `windSwayFrequencyHertz` (0.4) lean the objects downwind and sway them in gusts rolling across them, in the vertex shader behind a uniform branch (no cost at 0, nothing placed again). Objects come to rest before impostors take over. While on and swaying objects are drawn, the scatter asks for every frame.
- 2e4e148: Callbacks are read through React 19.2's `useEffectEvent`, so the `react` peer range starts at 19.2 and an inline arrow function reloads nothing: `createWorker`, `transformRequest` and `onStyleImageMissing` on the sources, `<Terrain material>`, and the event handlers of the hooks and components. `createMaterial` is renamed `material` (`Terrain` option and prop, `TerrainStyle.material`); a new `material` function applies to tiles loaded afterwards, so remount `<Terrain key>` to restyle.

### Patch Changes

- 2ac006d: `<AnchorHtml position>` places your own HTML at a place, `<Anchor position>` holds three.js children, and `useAnchorDrag` drags either; the library draws no markup and injects no CSS. Positions are `[longitudeDegrees, latitudeDegrees, heightMeters]` tuples, also in core: the core `GeographicAnchor` is now `Anchor` (`earth.createAnchor(position)`, `anchor.setPosition(position)`) and `AnchorHtml` is its DOM twin. `Marker`, `Popup`, `useMarker`, `defaultOverlayStyles` and the `earthkit-*` CSS classes and variables are gone: render a popup as an `<AnchorHtml>` while something is selected. `Geocoder` no longer takes `marker` or `markerContainer`: draw the selection from its state.
- 1fcb046: `<EarthProvider>` sits outside `<Canvas>`, owns the vanilla `Earth` and takes its settings (`initialView`, `view`, `viewTransitionSeconds`, `date`, `cameraLimits`, `plugins`), so a panel next to the canvas reads the same map as the components inside it (`useEarth`, `useEarthView`, `useEarthEvent`). `<Earth>` now only connects that instance to the canvas's renderer and frame loop (`renderPipeline` stays on it) and throws `<Earth> must sit inside <EarthProvider>` without one: wrap every `<Canvas>` in `<EarthProvider>` and move the props above onto it. Each provider is its own map, so several fit on one page.
- 3b72275: First beta: every `@earthkit` package moves from the `alpha` to the `beta` dist-tag (`npm i @earthkit/globe@beta`). The
  APIs may still change before 1.0.
- 284821b: Every React component now makes its vanilla instance once per mount with the new `useInstance(create, dependencies)` hook (exported from `@earthkit/globe/react`, for your own components and plugins too), which disposes it on unmount and keeps one live instance through StrictMode's double mount, so `<Earth>`, `<Atmosphere>`, `<Water>`, `<Marker>`, `<Popup>` and the headless controls no longer leak or dispose early. `<Terrain>` and `<Imagery>` build in the commit that mounts their sources, without an extra render, and changing `<Earth initialView>` after mount now warns in development and says to remount with a `key`.
- 6d52597: Every export has JSDoc with an `@example` that is typechecked against the source.
- f692118: The packages now build for ES2024, and the code follows a strict type-aware lint with no change in behaviour.
- ea72287: Breaking: plugins install through providers. `<EarthProvider plugins>` and `usePlugin` are removed; `createPluginStore` (with `StatefulPlugin`) makes a plugin's provider and selector hook, and `useInstallPlugin` is what a plugin package's own components use. `@earthkit/draw` gets `DrawProvider` and `useDraw(selector)` (state, actions and `instance` in one store, like `useEarth`) and `@earthkit/measure` gets `MeasureProvider` and `useMeasure(selector)`; `useDrawState`, `useMeasureState` are removed, and `useDrawEvent` and `useElevationProfile` read the provider instead of taking an instance.

  Migration: replace `<EarthProvider plugins={[draw]}>` and `useDrawState(draw)` with `<DrawProvider>` inside `<EarthProvider>` and `useDraw(state => state)` (`const [mode, setMode] = useDraw(s => [s.mode, s.setMode])`); `useDraw()` is the `Draw`. Likewise for `Measure`. For any other plugin, `createPluginStore({ name, create })`.

- 780f095: GPU culling packs each tile's objects by distance band, nearest first, so each level of detail draws only its own objects and those crossfading into it: the full geometry no longer runs, collapsed, for every far object. In the scatter example from 180 m the conifers' full mesh runs for 449 objects instead of 8,070.
- 8fa12f2: Refactor for the strict lint rules; placement output is unchanged. Changed public signatures:

  - `startLevelForRegion(region, spacingMeters, maximumCount)`: the region is one `ScatterRegion` tuple (west, south, east, north in radians) in place of four numbers.
  - `regionCandidates(region, spacingMeters, level, seed)`: the region is one `ScatterRegion` tuple.
  - `patchWeight(longitudeRadians, latitudeRadians, patches)`: `coverage`, `patchSizeMeters` and `seed` move into a `ScatterPatches` object.
  - `zoomForRegion(region, zoom, minimumZoom)`: the region is one `ScatterRegion` tuple.
  - `fillPolygon(grid, polygon)`: takes a `ScatterFillGrid` (`weights`, `size`, `westDegrees`, `southDegrees`, `eastDegrees`, `northDegrees`, optional `properties`) and a `ScatterFillPolygon` (`rings`, `weight`, optional `values`).
  - New exported types: `ScatterRegion`, `ScatterPatches` (`@earthkit/scatter/placement`), `ScatterFillGrid`, `ScatterFillPolygon` (and `ScatterRegion`) from `@earthkit/scatter`.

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
