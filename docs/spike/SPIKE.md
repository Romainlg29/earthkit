# Spike: terrain, imagery and atmosphere on R3F v10 WebGPU

## The flat map (2D) and the globe-to-map morph

```tsx
<Earth view={view /* '3d' | '2d' */} viewTransitionSeconds={1.5}>…</Earth>
// vanilla: earth.setView('2d', { durationSeconds: 1.5 }); earth.view.morph goes 0 → 1
```

How it works (`src/view/`, `src/tiles/FlatMapPlugin.ts`, `src/tiles/EarthTilesRenderer.ts`):

- **Where the map lies.** The flat map is spherical Web Mercator (what XYZ raster servers use), laid on the plane
  tangent to WGS84 at an anchor: the point the camera looks at when the morph starts. It is scaled by
  cos(anchor latitude), so around the anchor the map and the globe coincide at true size, and the camera never
  jumps. Heights are scaled by Mercator's local factor too, so relief keeps its shape. Going back to 3D
  re-anchors under the screen centre first (the camera is carried along), so the globe rolls up around the
  place you are looking at.
- **Morph in the vertex shader.** Each terrain mesh gets a `positionFlat` attribute at load: every vertex
  converted to Mercator on the CPU in double precision (Bowring's closed form, about 0.2 ms per tile), relative
  to the mesh's own flat centre. The tile material's `positionNode` mixes globe and flat positions. On the globe
  it returns the original position bit for bit (identity matrix, weight 0), so 3D is unchanged.
- **Precision on the map.** For each draw on the map, the mesh's `matrixWorld` is swapped for its flat frame
  (the anchor plane offset to the mesh's flat centre) and restored right after the draw, so
  `renderer.highPrecision` keeps centimetres in 2D as in 3D, and raycasts between frames see the globe.
- **Imagery stays aligned** by construction: the overlay UVs are vertex attributes, so they move with the
  vertices. The 2D check shows the same checker as 3D (97 % of pixels).
- **Tile selection on the map.** `EarthTilesRenderer` projects each tile's region onto the map plane and scales
  its geometric error by Mercator's enlargement there. During the morph a tile loads if either view needs it.
  Tiles without a region volume (boxes, spheres) are selected as on the globe.
- **Atmosphere and light.** Sky, haze and the sun fade out with the morph (`atmosphere.opacity`). On the map,
  standard tile materials emit their imagery colour, so night and slopes don't darken the map;
  `<Atmosphere>` scales it to undo its exposure. Lights of your own are not faded for you: scale them by
  `1 - earth.view.morph`.
- **Controls.** `EarthViewControls` (vanilla, used by `<EarthControls>`) drives a `CameraController` on each view:
  `GlobeController` on the globe and `FlatMapController` on the map plane (our own, both on
  `PointerCameraController`; 3DTilesRenderer's controls are gone), or an app's own controllers: pan,
  zoom to cursor and rotate, top-down by default (`maximumFlatMapTiltDegrees` allows tilt). Input is ignored
  while morphing. The camera is kept above the highest loaded terrain under it.
- **No seam at ±180°.** Each mesh and tile is placed on the copy of the world nearest the anchor.

| Check (SwiftShader, fixtures) | Result |
| --- | --- |
| 2D, atmosphere off and on | 97 % checker pixels, no errors |
| 3D map checks after the change | unchanged (78 % checker; 92 % sky or haze) |
| Precision, highPrecision on | unchanged: 1 cm = 128.7 px, worst error 0.7 px |
| Unit tests | 76 pass |

![2D map](map-2d.png)

Morph from 12,000 km, with the atmosphere: globe, halfway, flat map.

![globe](morph-0-globe.png) ![halfway](morph-1-middle.png) ![flat map](morph-2-map.png)

Not done yet:

- 2.5D "columbus" view, and copies of the world side by side when zoomed out in 2D.
- Normals on the map are the globe's turned into the map plane (right near the anchor, tilted far from it).
  It only shows with your own lights on the map, since the atmosphere's sun is faded out there.
- Halfway through the morph, the blended geometry can sit outside both views' frusta, so a tile at the edge
  may drop out for a frame or two. Not seen in testing.
- The camera's lower limit in 2D uses the tile regions' maximum height, not the terrain itself.
- The `Earth` must stay at the scene origin (as `setCameraView` and the controls already assume).

## Map camera, project / unproject and events (`earth.camera`)

```ts
earth.camera.getView() // { center: [longitudeDegrees, latitudeDegrees, heightMeters], zoom, headingDegrees, pitchDegrees, distanceMeters }
earth.camera.jumpTo({ center: [2.35, 48.86], zoom: 12 })
earth.camera.getBounds(); earth.project(position); earth.unproject({ xPixels, yPixels }); earth.queryTerrainElevation(position)
earth.addEventListener('moveend', …) // React: useEarthCamera(), useEarthEvent('moveend', …)
```

How it works (`src/core/EarthCamera.ts`, `events.ts`, `projection.ts`, `zoom.ts`):

- **Zoom is MapLibre's** (512-pixel tiles), measured at the screen centre from the camera's distance to it
  and its focal length in CSS pixels: on the globe from ground metres per pixel at the centre's latitude, on
  the flat map from Web Mercator metres per pixel (the map's flat coordinates). At the morph anchor both
  agree by construction, so a morph keeps centre, zoom and heading (the browser check measures 2·10⁻⁶ zoom).
- **The centre and `unproject` follow the terrain**: a raycast on the loaded tiles (3DTilesRenderer's own
  raycast, first hit only), the ellipsoid where none is loaded. On the flat map the screen ray is taken into
  flat coordinates and settled on the relief in four fixed-point steps (plane at the height
  `queryTerrainElevation` finds under the last guess), since the map's geometry only exists in the shader.
- **`project` follows the morph exactly**: the tile shader mixes globe and flat positions linearly in the
  Earth's frame, so the projected point is the same mix. Points beyond the ellipsoid's horizon are hidden
  with Cesium's ellipsoidal occluder test; terrain does not hide points yet.
- **World copies**: on the flat map, `project` and `jumpTo` use the copy of the world around the camera
  (`view.worldCopyReferenceXMeters`), so a place stays under the camera through a long pan across the
  antimeridian, and `getBounds` keeps longitudes continuous across copies (a view wider than one world spans
  every longitude).
- **Camera placement looks straight down without degenerating**: `placeCameraAround` builds the camera's
  basis from heading and pitch instead of `lookAt`, and `setCameraView` now uses it.
- **Events need no hooks in the controls**: `Earth.update` compares the camera's world matrix, field of view
  and canvas size with the last frame, so controls, `jumpTo`, the morph and app code all produce
  `movestart` / `move` / `moveend` (a running morph counts as one move). `idle` waits for the tileset root,
  3DTilesRenderer's running tasks (download, parse, child preparation), a pending `needs-update` (a loaded
  tile not yet shown) or `load-error`, queued imagery compositions and a running atmosphere generation (a
  failed one does not hold it back); `load` is the first `idle`.
- **Bounds** walk the screen's edges on the ellipsoid (the map's plane in 2D), bisect to the horizon where
  an edge goes from ground to sky, add the globe's outline where it is on screen (exact: the ellipsoid's
  outline is a circle in the frame where it is the unit sphere), and open to every longitude over a pole.
  `Earth.update` asks for one more frame after a move so `moveend` fires with `frameloop="demand"`, and
  `jumpTo` dispatches `framerequest`, which `<Earth>` turns into `invalidate()`.
- Changed from the brief: no edits to `EarthControls.ts` (motion is detected, not reported), and zoom
  helpers live in `zoom.ts` for the 2D thread and later workstreams to share.

| Check | Result |
| --- | --- |
| Fixture terrain (3.9 km hill), pitched camera: unproject → project | 3·10⁻⁸ px |
| unproject height vs `queryTerrainElevation`; terrain point → screen → back | 0 m; 3 µm |
| Flat map: unproject → project | 2·10⁻⁹ px |
| `getView` before / after the morph (top-down) | same centre, zoom within 2·10⁻⁶ |
| Morph events | `movestart`, `moveend`, `idle` |

With relief under a pitched camera, the morph anchors on the ellipsoid
point under the screen centre rather than the terrain point, so the centre shifts by the relief's parallax
during a 3D→2D morph. `getBounds` ignores terrain. `idle` does not wait for imagery added after tiles loaded
(those textures download outside 3DTilesRenderer's counters).

## Camera animations and pointer events (W1b)

```ts
await earth.camera.flyTo({ center: [2.35, 48.86], zoom: 12 }) // true, or false when stopped
earth.camera.fitBounds(bounds, { paddingPixels: 40 }); earth.camera.setPadding({ leftPixels: 320 })
earth.addEventListener('click', event => event.geographic) // <Earth initialView={…}>, formatViewHash / parseViewHash
```

How it works (`src/core/cameraAnimation.ts`, `EarthCamera.ts`, `events.ts`, `Earth.ts`, `viewHash.ts`):

- **Animations are view interpolations replayed through `jumpTo`'s placement**: each frame computes a full
  view (centre, height, zoom, heading, pitch) and places the camera with it, so they behave the same on the
  globe and on the flat map, world copies included. `Earth.update` advances them before the morph and the
  tiles, so tiles load for the frame's pose. The centre moves along a great circle on the globe and a
  straight Mercator line on the map; heading goes the short way round.
- **`flyTo` is MapLibre's van Wijk–Nuij curve** (`createFlightPath`: `curve`, `speed`, `screenSpeed`,
  `minimumZoom`, `maximumDurationSeconds`), with the distance measured in Mercator pixels at the start zoom.
  With nothing to fly over (only heading or pitch change) it eases, as MapLibre does.
- **The end height is re-read every frame**: coarse quantized-mesh tiles sit up to 2 km below the ground (the
  chord of a large tile), so a height read at the start left the camera kilometres off once Paris loaded
  (the browser check caught zoom 12.9 instead of 11). Re-reading the terrain under the end centre each frame
  lets the flight land on the tiles that load as it approaches.
- **Promises, not events, report the end**: each animation returns `Promise<boolean>`, false when stopped by
  `stop()`, `jumpTo`, another animation, a morph or user input. User input is the controls' own `start`
  event (3DTilesRenderer fires it on drag, wheel and double tap), hooked in `EarthViewControls`, not in
  `FlatMapControls`. `prefers-reduced-motion` turns every animation into a jump unless `essential`.
  Animations called before the first frame wait for the camera, and `initialView` applies without
  stopping them. The first step counts one frame at most, so a host idle for seconds does not skip ahead.
- **Padding slides the camera across its screen plane** instead of shifting the projection's principal
  point: the target lands at the padded centre with heading and pitch untouched, no change to the
  projection matrix (which R3F, the atmosphere and the controls also own). `getView` casts its ray through
  the padded centre and measures distance along the camera's axis, so zoom keeps meaning the scale there.
- **`cameraForBounds` fits on the map, then on screen**: the Web Mercator fit (MapLibre's maths, with
  heading and uneven padding) is exact on the flat map seen from above; on the globe it is off by up to 6 px
  for a 13°-wide box (Mercator's scale changes across the box), and tilted views are worse. Up to six steps
  then place a copy of the camera, project the box's edges and correct zoom and centre, so the box touches
  the padding within half a pixel on the globe too, tilted or not. When part of the box starts past the
  horizon (a Pacific-wide box), it first zooms out a level at a time until all of it shows.
- **Zoom / rotate / pitch events** come from the same per-frame comparison as `move`, on a cheap
  ellipsoid-only view (no terrain raycast). `zoom` follows ground metres per pixel, not `getView().zoom`,
  which changes with latitude on the globe while panning at a fixed altitude.
- **Pointer events**: `earth.attachPointerEvents(element, { canvas })` (`<Earth>` calls it with R3F's event
  source and the canvas, so positions stay right with an `eventSource` that is not the canvas) dispatches `click` (press and
  release within 3 px, MapLibre's tolerance), `doubleclick`, `contextmenu` and `pointermove`. Nothing is
  measured without a listener, and `geographic` is a lazy getter, so `pointermove` costs no raycast unless a
  listener reads it.
- Changed from the brief: no `rollDegrees` (nothing in the camera vocabulary uses it yet), the hash is
  pure functions rather than a URL writer (the app owns `history`), and `animating` replaces MapLibre's
  `isMoving` (movement is already the `movestart` / `moveend` pair).

| Check (fixtures, SwiftShader) | Result |
| --- | --- |
| `flyTo` Tokyo → Paris, 4 s, globe and flat map | ends at the view within 10⁻¹² ° and 2·10⁻¹³ zoom; zooms out to about 2 |
| Events during the flights | `movestart, zoomstart, rotatestart, zoomend, rotateend, moveend` |
| Mouse wheel during a 20 s flight | promise resolves false |
| `fitBounds` with 40 px padding, globe | corners inside the padding |
| Click at the centre over the 3.9 km hill | exact position, height equals `queryTerrainElevation`; a drag is not a click |
| Unit tests: `fitBounds` on both views, 5 boxes (city, uneven padding, antimeridian, rotated, view padding) | inside and snug within 0.5 px |

Not done yet: `rollDegrees`, `around` for `zoomTo`, the `offset` option, animating `padding`.

## Vector map styles (`src/vector/`)

`<Imagery><MapStyleSource url="https://…/style.json" /></Imagery>` drapes a MapLibre style (version 8) on the
terrain. Vector sources can be XYZ `tiles`, a TileJSON `url`, or a PMTiles archive (`pmtiles://https://…`).
Vanilla: `new Imagery({ sources: [new MapStyleSource({ url })] })`, and `imagery.dispose()` after removing it.

How it works:

- A module worker (`vector-worker.js` in the build) fetches tiles, decodes MVT, evaluates the style's filters and
  properties with `@maplibre/maplibre-gl-style-spec` (the same expression engine as MapLibre), tessellates
  fills, lines (joins, caps, dashes, gap width, offset) and circles, and lays out text labels: SDF glyphs from the
  style's `glyphs` server, or drawn locally with TinySDF when there is none; point and line placement, wrapping,
  anchors, halos, per-tile collision with `symbol-sort-key` and top layers first. It returns typed arrays,
  transferred, not copied. If the worker cannot start, tiles are processed on the main thread with a warning.
- The main thread never rasterises tiles. For each terrain tile's region, the covering vector tiles are drawn
  straight into the region's texture at its own resolution, with 4× MSAA in a shared scratch target, through the
  existing `ImageryCompositor` (same 2 ms budget and priorities as raster). One draw per tile and layer group;
  fragments outside the tile square are dropped so buffers never overdraw neighbours, so fills and lines that lie
  wholly outside it (beyond their stroke's reach) are not tessellated at all: 55 % of them on 100,000 parcels. A ring
  of neighbour tiles is read only for draped labels and layers with reach, which cross tile edges.
- The style is evaluated at the region's zoom (512-pixel tiles, as MapLibre). Past the data's maximum zoom,
  tiles are overzoomed (widths and text keep their pixel size); terrain tiles split up to `maximumZoom` (20).
- Processed tiles stay in a 32 MB cache of unused buckets (`retainedTileBytes`); raw tiles in the worker LRU.

GeoJSON sources (with clustering and `line-gradient`) are drawn too, see W2 below.

Heatmap layers: see W11 below; raster, hillshade and colour relief: see W7 below. Not supported yet: icons along
lines and on draped labels (point icons face the viewer, see W6 part 3 below; right-to-left, complex scripts and vertical text are covered in W13 below; `fill-extrusion` stands in 3D, see W12 below), line labels colliding across
tiles with `symbols: 'draped'` (labels face the viewer and collide on the whole screen by default, see W6 below), and symbol layers below shape layers (all labels draw on top). Tile, TileJSON and glyph requests go
through the worker's `fetch` with `requestHeaders` and the source's `transformRequest` / protocols, not
3DTilesRenderer's `preprocessURL` (the style request does). Draped labels (line labels, or every label with `symbols: 'draped'`) change size by 2× where neighbouring
terrain tiles are textured at different zooms: draped text has a fixed size on the ground.

| Check (fixtures: synthetic water, roads, places; SwiftShader) | Result |
| --- | --- |
| Overview, atmosphere off | water, roads and place labels drape on terrain; 106 regions composed, no errors |
| Close-up, 9 km, 50° pitch | road names follow the roads upright, labels sharp at region resolution |
| WebGL2 fallback | same image as WebGPU |
| Raster map checks | unchanged |
| Unit tests | 32 new, 98 total (style evaluation, tessellation areas, glyph PBF and atlas, shaping and placement, TileJSON, TMS, PMTiles range requests, caches, region tiles, ring reach) |

![vector map](map-vector-overview.png) ![close-up](map-vector-close.png) ![with atmosphere](map-vector-atmosphere.png)

### Redrawing changed regions: `invalidate(bounds)` (F1)

`MapStyleSource.invalidate(bounds?)` redraws what changed on the tile server, with no flicker and no hole. It is
the foundation GeoJSON `setData`, style edits, feature-state and runtime images will build on.

- Regions are redrawn **in place**. `drawRegion` already renders into the shared multisampled scratch target and
  resolves into the region's own target, so a redraw enqueues a new job into the same `RenderTarget`: the terrain
  material keeps sampling the old content until one copy pass overwrites it. No texture swap, no 3DTilesRenderer
  private API.
- The worker forgets raw tiles overlapping the bounds (a new `invalidate` message; messages are ordered, so later
  tile requests fetch again). Processed buckets in the bounds are `discard`ed from the `RefCountedCache`: the next
  lock loads them again, while regions still drawing with the old bucket hold it through a **lease** (`acquire`),
  so a release can never hit the new entry. Buckets outside the bounds stay cached: only changed tiles are refetched.
- **Which regions redraw** is exact rather than a widened box: a region redraws when any tile it draws overlaps the
  bounds, including the label ring (neighbour tiles whose labels reach in). This replaces the brief's "widen the
  bounds by the label reach" with the same test the region uses to pick its tiles, so it cannot drift from it.
- Bounds crossing the antimeridian (west > east) become two rectangles in normalised Web Mercator; 360° or more is
  everything; a point or line is widened by 1e-12 so it touches the tiles it lies on, while tiles that only share
  an edge with real bounds are left out.
- A region invalidated **while loading** finishes and shows what it drew, then redraws once (a stale flag per load
  in flight rather than a generation counter, so nothing per key outlives the load). A region invalidated during its
  own redraw redraws once more after. A region released mid-redraw aborts the redraw before its target is freed.
- **Scheduling**: `ImageryCompositor` has a third queue, `recomposition`, between `waited` (first textures of
  visible tiles) and `preload`, under the same per-frame budget. Invalidations mark regions synchronously and start
  their redraws from `runBeforeNextRender`, a once-per-frame task, so calls within a frame coalesce into one redraw
  per region.
- Refetches cannot come back stale from the browser: the worker remembers the last 4096 tiles it fetched, and
  those in the bounds are fetched once with `cache: 'no-cache'` (a conditional request, 304 when unchanged). A
  PMTiles source gets a fresh reader on any invalidate (header and every directory read again: pmtiles' own
  cache invalidation keeps leaf directories), and its range requests revalidate from then on.
- A cache disposed while leases are out ignores their later release, so a disposed overlay keeps nothing.
- `earth.inspect().terrain.imageryRecompositionsPending` counts regions waiting or redrawing; redraws also count
  in `imageryTilesComposited`.
- Raster overlays (`XYZImageryOverlay`) are out of scope: their exact-tile fast path hands the source texture to
  terrain materials, so a redraw would need to rebind materials through upstream private state (W7 / W14 if needed).

| Check | Result |
| --- | --- |
| Unit tests | 13 new (158 total): only overlapping regions (label ring included) redraw, antimeridian, invalidation during a load and during a redraw end fresh, released regions stop redrawing, coalescing, leases and dispose, queue order, worker raw-tile cache and revalidation, replaced PMTiles archive |
| Browser (`?fixtures&map=vector&test=invalidate`, SwiftShader) | the fixture server recolours the lakes, `invalidate(bounds)` around them: of 106 regions held, 90 reach into the bounds and redraw once each; lakes go from blue to pink, and every screenshot taken while redrawing still shows them (no missing texture) |

![before](map-vector-invalidate-before.png) ![after](map-vector-invalidate-after.png)

### Runtime style API and feature-state (W3)

The style can change after it loaded. `MapStyleSource` has MapLibre's methods (`setPaintProperty`,
`setLayoutProperty`, `setFilter`, `setLayerZoomRange`, `setLayerVisibility`, `addLayer` / `removeLayer` /
`moveLayer`, `addSource` / `removeSource`, `setStyle` with the style specification's `diff`,
`setGlobalStateProperty`, `setFeatureState` / `removeFeatureState` / `getFeatureState`, `transformRequest`,
`addProtocol`) and `styledata` / `sourcedata` / `error` events. `<StyleLayer>` wraps a vanilla `StyleLayer`
that diffs its props into those calls and survives `setStyle`. `<MapStyleSource>` applies a new `url` or
`style` prop with `setStyle` instead of rebuilding.

How it works:

- **One model, many renderers.** `MapStyle` (main thread) holds the document as it is now, feature-state and
  `global-state` values. Setters check their arguments against the document (`worker/styleDocument.ts`, the
  same code the worker runs, so the two copies cannot drift) and hand the change to every overlay, batched
  per microtask and numbered. An overlay starts its worker from a snapshot and sends only changes numbered
  after it, so nothing is applied twice or lost (including the fall back to the main thread when the worker
  fails).
- **Worker protocol.** Style edits travel as `{ type: 'style', commands }`, where a command has the shape of the
  style specification's `diff` output (`{ command: 'setPaintProperty', args }`), so `setStyle` sends `diff()`
  as is. A change `diff` cannot express (glyphs, sprite, base URL) sends `reload`, which keeps the glyph atlas
  and colour slots so buckets still on screen stay valid. `featureState` carries feature-state changes.
  Results may carry `featureColors`, applied before the result resolves (like the glyph atlas), so a bucket
  never arrives before the slot colours it uses. The worker asks the main thread to resolve requests
  (`resource` messages) only when there is a `transformRequest` or a non-http scheme.
- **What gets processed again.** The worker answers which sources to rebuild: the sources of changed layers,
  and those whose layer order or layer groups moved (groups set draw order across sources; a new layer of
  another source between two layers of one source renumbers the groups above it). `global-state` changes
  rebuild only sources whose layers read the changed name (`globalStateRefs`). Rebuilding re-tessellates from
  the worker's raw-tile cache: nothing is fetched. The overlay discards those buckets (`rebuildTiles`) and
  redraws regions in place through F1's machinery. Deviation from the brief: re-tessellation is per tile and
  source, not per layer. Keeping per-layer geometry would need per-layer buffers in every bucket for a rare
  gain (a paint change on one layer of a source re-tessellates the source's other layers in that tile, a few
  milliseconds in the worker).
- **Feature-state.** Measured first, as the brief asked: re-tessellating a tile for a hover change costs the
  whole tile (labels included) plus a worker round trip per tile. Default design kept, with one change: a
  per-vertex *slot* instead of a feature index. The worker gives each (feature, layer, colour role, zoom) of a
  layer whose colour or opacity reads feature-state a slot in a colour table (`FeatureColorTable`, 1024 wide,
  up to 1024 rows); vertices carry the slot, and the shape material reads the colour from the table texture in
  the vertex stage. A state change re-evaluates the feature's slots in the worker (the full expression,
  any shape) and sends the changed colours; the overlay redraws only regions whose buckets hold the feature
  (an index from feature key to loaded buckets, built from each bucket's `featureStateKeys`: W4's feature
  index can replace it). No tile is processed. State-dependent paint that changes geometry (`line-width`,
  `circle-radius`, any text paint) lists the feature in `rebuildFeatureKeys`, and a change re-tessellates the
  tiles holding it; a bucket started before such a change is processed again on arrival
  (`featureStateVersion`). Features in slot layers are tessellated even while transparent, so a highlight can
  appear. Past a million slots, colours are baked and those features take the rebuild path.
- **`promoteId`** on vector sources (string, or per source layer) gives tiles without ids feature-state.

| Check (fixtures, SwiftShader; correctness only, never frame times) | Result |
| --- | --- |
| `setPaintProperty('water', 'fill-color', pink)` | lakes 0.44 % blue → 0.43 % pink, 106 regions redrawn |
| `setLayerVisibility('water', false)`, then back | lakes gone, then back blue |
| `addLayer` (hover layer) + `setFeatureState` on one lake of three | one lake pink, 0 tiles processed, 50 regions redrawn, 2.1 s to settle on the CPU rasteriser |

`setStyle` is asynchronous even for an object (the style specification's `diff` loads on first use, to keep it
out of the main bundle): changes made while it resolves are held and applied to the new style, and the last of
overlapping calls wins. Feature colour slots and W5's patterns share one set of shape materials (plain, slotted,
patterned, both); a patterned fill or line bakes its opacity, so a state-dependent opacity there re-tessellates.

Hover recomposition on a device still needs measuring (SwiftShader rasterises on the CPU; the 2.1 s above is
50 region redraws there). Not done: `zoom` in expressions is still evaluated at each region's integer level,
so zoom-interpolated paint steps per level (W6 brings a camera zoom); `setSprite` and `setGlyphs` reload the
style; a source added at a zoom where terrain tiles had no content shows once those tiles reload.

### Sprites, image atlas and patterns (W5)

`fill-pattern`, `line-pattern` and `background-pattern` draw images from the style's `sprite` (URL or MapLibre 3
array, `@2x` on high-density screens, falling back to 1x), and `MapStyleSource.addImage` / `updateImage` /
`removeImage` / `hasImage` add runtime images, with `onStyleImageMissing` (MapLibre's `styleimagemissing`).

- The worker (`worker/sprites.ts`) fetches the sprite JSON and PNG and decodes them with `createImageBitmap` +
  `OffscreenCanvas`. Images are packed into an RGBA atlas (`worker/imageAtlas.ts`, a shelf packer like the glyph
  atlas) **only when a tile or the background first uses them**, not the whole sheet. Entries are premultiplied
  (so linear filtering does not darken transparent edges) and padded with a wrapped copy of their opposite edges
  (so repeats filter seamlessly). Changes travel as `imageAtlas` on any worker result and are applied before it
  resolves, as glyphs are; `MapStyleOverlay.imageAtlas` is the main-thread copy, public for plugins (W17).
- **Patterns stay in the shape mesh, in style order.** A tile with any pattern gets two extra vertex attributes
  (atlas rectangle as normalised 16-bit, image coordinates as floats) and a second shape material; tiles without
  patterns keep the colour-only material and no extra bytes. The shader picks pattern or colour per vertex,
  `fract`s the image coordinates into the rectangle, unpremultiplies and decodes sRGB; the vertex alpha carries the
  opacity.
- Fill coordinates are in image pixels anchored at the world's top-left corner; each tile's offset into the
  repeating image is reduced modulo the image in 64-bit in the worker, so 32-bit vertex values stay small at zoom
  20 and patterns continue across tiles and regions. Line coordinates run along the line (cumulative distance)
  and across its width, with the image scaled so its height spans the width (MapLibre); mitre vertices use the
  mean direction, stretched by the mitre, so the across coordinate stays on the edges. The background pattern is
  a uniform-driven quad with the same world anchoring, offset reduced on the CPU, drawn over the background
  colour (one colour and one pattern per zoom: a translucent colour layer above a pattern draws under it).
- **Image changes redraw only what uses them.** Buckets list the image ids they asked for (and which were missing);
  the overlay keeps an image id → bucket keys record that outlives cache eviction (pruned to tiles of held regions and cached buckets
  on each change), so regions whose buckets left the 32 MB cache still redraw.
  The worker answers an image change with `rebuild`: false when the image was rewritten in place (same size and
  pixel ratio), so regions drawing those buckets are only redrawn through F1's in-place redraw; true when it
  appeared, disappeared or moved, so those buckets are re-tessellated from the worker's raw-tile cache (no
  refetch). Buckets still processing during a change are rebuilt too. Label-ring placements are skipped (patterns
  are shapes). The helpers are `rebuildTiles(matches)` and `redrawRegions(bucketKeys)`, names shared with W3.
- Deviation from the brief: `updateImage` accepts another size (it rebuilds instead of throwing as MapLibre
  does). Icon metadata (`sdf`, `stretchX/Y`, `content`) is parsed and kept; W6 part 3 packs icons in their own
  transparent-padded slot rather than the wrapped one.

| Check (`?fixtures&map=patterns`, SwiftShader) | Result |
| --- | --- |
| WebGPU and WebGL2 | green checks (background) on 83 % of the view, blue stripes on the lakes, red and white dashes along primary roads; the lake using `hatch` (not in the sprite) draws nothing and is reported once |
| `addImage('hatch')`, then `updateImage` (same size) | the lake turns magenta, then yellow; the update redrew 46 of 50 regions (the fixture lake's zoom 10 tile covers most of the view) with no re-tessellation |
| Unit tests | 18 new: sprite URLs and index, atlas padding, premultiplication, in-place rewrite and slot reuse, fill and line pattern coordinates, cross-tile continuity, processor sprites (@2x, array sprites, fallback, failures, runtime images), redraw scope, missing-image reports (background included), evicted buckets, background stacking, `MapStyleSource` image API |

![patterns](map-vector-patterns-webgpu.png) ![addImage](map-vector-patterns-webgpu-added.png)

### Screen-space symbols (W6), part 1: point labels facing the viewer

Point-placed labels no longer go into region textures: they stand upright on the screen at their `text-size`
(`MapStyleSourceOptions.symbols`, default `'screen'`; `'draped'` keeps the old path).

- **Which tiles.** Terrain regions vary in zoom across the screen, so labels taken from them would repeat or
  vanish at the seams. `CameraTilePyramid.ts` picks symbol tiles from the camera instead, as MapLibre's source
  cache: a quadtree from zoom 0, culled by the visible cap of the globe (exact nearest-point test, a degree of
  slack and room for 9 km summits past the horizon) and, from zoom 6, the column its terrain may fill against each plane
  of the view (a sphere around the tile kept a sixth more, beside and behind the camera), split while a tile's half-edge spans more
  than 512 px. Tiles reaching behind the camera estimate their size from their distance, floored at the
  camera's height, so a view along the ground stops at about 80 tiles instead of splitting to zoom 21 underfoot.
  Capped at 128 tiles. Past the data's maximum zoom a tile overzooms its parent's data. The tiles are reused by
  W12's extrusions.
- **Worker.** A symbol tile (`TileRequest.symbols`, cache key prefix `s:`) shapes each point label once, glyph
  corners in pixels of a 24 px font around the anchor, `text-size` evaluated at the tile's zoom and the next so
  the main thread interpolates by the camera zoom. Label key: layer id and text.
- **Each frame** (`ScreenSymbols.update`, from `Earth.update`): anchors are lifted onto the terrain as drawn,
  projected with double-precision matrices, and culled behind the ellipsoid's horizon. Sizes follow MapLibre's
  perspective ratio, `clamp(0.5 + 0.5 · centreDistance / w, 0, 4)`. Heights come from `TerrainHeights`
  (`src/tiles/terrainHeights.ts`): the deepest visible terrain tile, a 16×16 longitude/latitude grid of its
  triangles built once per geometry, barycentric in ECEF, skirts skipped. A raycast per label was far too slow
  (88 reads pending after seconds on SwiftShader). Reads are budgeted (512 reads or 1 ms of reading a frame), refreshed every
  3 s, and clamped at −500 m: coarse terrain cuts a chord kilometres below the curved Earth, which put labels
  behind the horizon. A label waits for its first read before it shows; where no terrain tile is loaded yet it
  stands on the ellipsoid and moves once a tile arrives, and refreshes snap to finer terrain without easing.
- **Placement** (`SymbolPlacement.ts`, pure, unit tested): one 64 px collision grid for the screen, at most every
  100 ms while the camera moves (positions still follow every frame). Order: higher style layer, then
  `symbol-sort-key`, then labels already showing (so equal labels do not swap as tiles change), then tile order.
  A label with the same key as one claimed within 24 px is a duplicate from an overlapping tile and is dropped.
  Opacity fades over 0.3 s and follows the label from one tile to its replacement; a tile being replaced stays
  drawn until its successor has loaded.
- **Drawing.** One mesh per tile, all sharing one TSL material. The vertex shader reads each label's anchor, scale
  and opacity from a float RGBA texture (16 bytes per label, uploaded only when a value changed), so glyph
  vertices never change after a tile loads; the tile's first slot is a per-object uniform. SDF fill and halo as
  draped text. Drawn in the scene pass without depth test, so the atmosphere hazes labels like the ground under
  them; colours follow `flatMapLuminance` on the map.
- **Idle.** With the camera still, nothing fading and no height waiting, `update` returns after picking tiles; a
  pass still runs every second to follow terrain that loaded finer. While the camera moves, tiles are chosen again
  at most every 100 ms, as labels are placed. Labels follow the imagery layer's `opacity`.

Deviations from MapLibre, for later parts: line-placed labels stay draped (done in part 2a below); `text-variable-anchor` takes its first
anchor (done in part 2b); labels are not hidden behind mountains, only behind the globe (done in part 2b); labels hide while the view morphs between
globe and map; on the flat map only the world copy nearest the camera has labels; each `MapStyleSource` places its
labels on its own, so two styles' labels can overlap. Positions are ECEF against the camera's world matrix: the
Earth group must not be moved or rotated in the scene for labels to line up.

| Check (`?fixtures&map=labels`, 124 towns and places, 40 km, SwiftShader) | Result |
| --- | --- |
| Top-down / pitched 60° | 43 / 34 shown, 81 / 90 collided, 0 overlapping boxes, 0 duplicates |
| Box height at the screen centre | 19.2 px top-down, 20.3 px pitched (16 px text + padding) |
| WebGL2, StrictMode, flat map, atmosphere on | same placement, no errors |
| Placement | 0.2 ms for 124 labels (2.4 ms on the first, with JIT warm-up) |
| `symbols: 'draped'` | no screen labels, labels drawn on the ground |

Frame times on phones are not measured yet: SwiftShader proves correctness only. Per frame the CPU work is one
projection per label of the drawn tiles and one 4-float write per changed label; the GPU draws one mesh per tile.

### Screen-space symbols (W6), part 2a: road names facing the viewer

Line-placed labels (`line`, `line-center`) now face the viewer too; with `symbols: 'screen'` no label is draped.

- **Worker.** Anchors as before (`symbol-spacing` at the tile's zoom, the label must fit on the line). For each,
  `lineLabelPaths` keeps the stretch of line within two label lengths each side of the anchor (a tile shows down
  to half its own scale, and the perspective ratio shrinks labels less than the ground), the anchor inserted as a
  point. The text is shaped once on one row; per glyph the tile stores its offset from the label's middle along
  the line and its half advance (`SymbolMesh.lineStarts`, `linePoints`, `glyphOffsets`, ...). Glyph corners are
  around each glyph's own centre on the baseline, with a `glyphIndex` vertex attribute.
- **Each frame** (`LineGlyphLayout.layout`): the stretch is projected at the anchor's terrain height,
  point by point as the walk reaches it (a far end behind the camera does not hide the label), and the glyphs are
  found by one incremental walk each way from the anchor, offsets times the label's scale. Upright: turned around
  when the first glyph lands right of the last by more than a tenth of the label's length, so a name on a road
  running up the screen does not turn back and forth. A label hides where a glyph runs off the stretch or the line
  turns more than `text-max-angle` summed over the label; one already shown keeps its last glyphs and fades out
  at the next placement instead of blinking. Each glyph gets an axis-aligned box of its rotated advance and text
  height. On the map, path points take the anchor's world copy.
- **Placement** collides those per-glyph boxes (`PlacementCandidate.boxes`), the label's bounds used only to find
  grid cells; feature queries hit the same boxes.
- **Drawing.** A second state texture holds each glyph's screen position and angle (12 of 16 bytes used); the
  vertex shader rotates the glyph's corner by its angle, point labels (`glyphIndex` −1) unchanged.

| Check (`?fixtures&map=vector`, 12 km, SwiftShader) | Result |
| --- | --- |
| Pitched 60° / top-down | 31 / 11 road names, none upside down, 0 overlapping glyph boxes, 0 duplicates |
| `?map=labels` (dense towns above the roads) | unchanged: towns win, road names collide away |

Deviations: road names are always viewer-facing (MapLibre's default for line placement is pitch-aligned, lying on
the ground); glyphs stand at the anchor's height, not each at its own; `text-offset` and multi-line text are not
applied along lines.

### Screen-space symbols (W6), part 2b: variable anchors and labels behind terrain

- **Variable anchors.** With `text-variable-anchor`, the worker shapes the text centred and stores, per anchor,
  the shift from the centred box: the anchor names the side of the text at the point, then `text-radial-offset`
  (on a diagonal for corners) or `text-offset` (its size, pointed away from the point), MapLibre's rules
  (`variableAnchorShifts`, `SymbolMesh.anchorShifts`). Placement tries the anchor the label's fade state
  showed with, then the others in order, and moves the box to the first that fits (`SymbolPlacement.placeAnchors`);
  the state texture gets the shifted position, so glyph vertices never change. In `?map=labels` the towns try
  five anchors: 56 of 124 labels show top-down instead of 43, 17 of them beside their point.
- **Terrain occlusion.** At each placement, a ray from the camera to each label's anchor (at its height) is read
  against the terrain as drawn at up to 12 points at fixed distances from the label, 150 m growing by 1.7× to
  about 50 km (fixed distances, so reads do not slide over a ridge as the camera pans; densest near the label),
  skipping points above 9 km with a closed-form height estimate along the chord. Ground more than 30 m above the
  ray hides the label: it stays a candidate with `hidden`, so it fades out like a collision and a copy in another
  tile can take over. Each style's pass stops after 1 ms: labels never read go first (a tile that just arrived), then
  the rest in turn from where the last pass stopped; with the camera still, the once-a-second pass places again, so
  terrain that loaded finer hides or shows labels. With no terrain under the label (not loaded, or off screen), it keeps its last answer (visible at first) until the cursor comes back (a height read near a tile edge can come back as the -500 m floor, and a ray ending under the ground would hide it; this made the road-name check flaky). Globe only. `inspect().terrain.symbols.labelsOccluded`.
  The fixture terrain is flat under the labels, so the browser checks only prove nothing is hidden wrongly; unit
  tests cover a ridge, a low hill, missing tiles, a slope and a wall in front of a label.

Deviations: `text-variable-anchor-offset` is not read; the 7 px baseline correction of vertical offsets is left
out; `text-justify: auto` does not follow the anchor (multi-line text stays centred); with `text-rotate` the
offset turns with the text; occlusion tests the anchor point only (MapLibre tests
depth per symbol in the shader), and is decided at placement, every 100 ms while moving.

### Screen-space symbols (W6), part 3: icons from the sprite atlas

- **Atlas.** `icon-image` (a name, a token string or a resolved image) is looked up in the style's sprite. Icons get
  their own slot in the W5 image atlas (key `\u0001icon\u0000<id>`) padded with transparent pixels instead of the
  wrapped edge patterns use, so linear filtering does not bleed the far edge into the quad. A sprite update rewrites
  the slot in place when its size, pixel ratio and `sdf` flag are unchanged.
- **Worker.** A point symbol with an icon gets one more quad in the same `SymbolMesh`, written before its glyphs
  and marked by its glyph index (-2 colour, -3 SDF), so one draw call still draws every label of a tile. The quad
  is in image pixels at icon-size 1, placed by `icon-anchor`, `icon-offset` and `icon-rotate`; `icon-size` at the
  tile's zoom and one deeper is stored per label (`SymbolMesh.iconSizes`), so the main thread scales the icon by
  icon-size and its text by text-size at the camera's zoom (the ratio rides in the shift texel, and also scales an
  SDF icon's halo). Its collision box (`SymbolMesh.iconBoxes`) is stored next to the text box. An icon alone
  collides with `icon-padding` (its widest side), `icon-allow-overlap` and `icon-ignore-placement`; icon with text
  uses `text-padding` for both boxes and one decision for both (overlap only when both flags allow it; MapLibre
  decides each part apart). A sprite change that moves an icon in the atlas processes the labels' tiles again. Missing images are reported as for patterns.
- **Placement.** An icon with text collides as two boxes (icon, then text). Variable anchors move only the text
  box: the icon stays on its point (`PlacementCandidate.anchorBoxStart`). The state texture now holds two texels
  per label, the anchor position and the anchor shift, so the shader shifts text and not the icon.
- **Shader.** Colour icons sample the image atlas premultiplied, sRGB to linear, times `icon-opacity` and the
  layer opacity; SDF icons read the atlas alpha as a distance field (MapLibre's 0.75 edge) and draw with
  `icon-color`, `icon-halo-color` and `icon-halo-width` through the glyph path.
- In `?map=labels` places carry a red pin and Mount Fuji a blue SDF disc with a white halo; the browser check
  counts icon labels and the red and blue pixels.

Not supported yet: icons along lines (`symbol-placement: line`), `icon-text-fit`, `icon-optional` /
`text-optional` (icon and text show or hide together), `icon-keep-upright`, `icon-pitch-alignment` and
`icon-rotation-alignment: map` (icons face the viewer), stretchable icons (`stretchX/Y`, `content`), and icons in
`symbols: 'draped'`.

### Feature querying and layer events (W4)

`earth.queryRenderedFeatures(point | box | nothing, { layers, filter, tolerancePixels })` and
`MapStyleSource.querySourceFeatures(sourceId, { sourceLayer, filter })` answer MapLibre-shaped features (`id`,
`properties`, GeoJSON `geometry` in degrees, `source`, `sourceLayer`, `state`, `layer`; rendered ones also
`mapStyleSource`). `earth.layerEvents` adds layer-scoped `click`, `doubleclick`, `contextmenu`, `pointermove`,
`pointerenter` and `pointerleave` (MapLibre's `mouseenter` / `mouseleave`), `addCursor` and `addHoverState`;
React has `<StyleLayer>` props `onClick`, `onPointerEnter`, `cursor` and `hoverState`. `Earth`
fires a new `pointerout` when the pointer leaves its element.

How it works:

- **Main thread: what is drawn there.** The screen point is unprojected (`earth.camera.unproject`, terrain
  raycast) into normalised Web Mercator. Each `MapStyleOverlay` reads the region textures of *visible* terrain
  tiles under it: it now follows 3DTilesRenderer's `setRegionVisible` (an upstream method without typings),
  because a region stays locked and loaded while its terrain tile is only cached, so after zooming out the old
  fine regions would otherwise answer. A point reads the finest visible region under it; a box every visible
  region it overlaps, each at its own level. The query sends those regions' tiles, with the label ring each region
  reads (same reach test as drawing), at the zoom each was drawn at: exactly what the terrain shows, and tiles
  already processed. A box is unprojected along its outline (16 samples) so pitch and the globe bend it; when part
  of the outline is on the sky (the whole globe in view), a 13 × 13 grid inside it is sampled and its hull used.
- **Worker: hit tests from the raw tiles.** No decoded features are kept per tile. The raw tile comes from the
  worker's raw-tile cache, and a grid index of feature boxes (`featureIndex.ts`, 16 × 16 cells, built from
  `feature.bbox()` without allocating points) is kept in a `WeakMap` keyed by the decoded tile, so it lives exactly
  as long as the raw tile. Candidates are decoded and tested as drawn: fills even-odd (holes are holes), lines by
  half width (gap lines are their two sides and the gap, hairlines one pixel, `line-offset` applied with mitred
  corners), circles by radius plus stroke, all at the drawn zoom's pixels. The query is clipped to the tile square,
  since a tile draws nothing outside it. Hit testers are a registry by layer type (`featureHitTesters`), not a
  `switch`, so custom types can add theirs.
- **Labels hit their placed boxes.** `processTile` now records the boxes of the labels it placed (with the source
  layer and feature index) in an LRU of 256 tiles, keyed to the decoded tile by a serial number (so the cache keeps
  no tile alive). A query reuses them while the raw tile and the compiled layers are the ones they were placed
  from; otherwise it lays the tile out again. A style change while a query loads tiles makes it start again (up to
  three tries), so an answer never mixes two styles. Labels sort above every shape, because
  they draw above every shape (top style layer first among themselves).
  Point labels facing the viewer (W6) are not in those boxes: the main thread hits them by their box on the screen
  (`ScreenSymbols.hitScreenLabels`, placed labels only), and the worker resolves each hit's symbol tile, source layer
  and feature index (`RenderedFeatureQuery.screenLabels`). A refresh after a feature-state change keeps the labels'
  fades and screen boxes, so hovering a label does not make it blink.
- **Order and duplicates.** Top imagery layer first; in a style, labels, then shapes from the top style layer down,
  later features in a tile first. A feature with an id is listed once per layer across tiles (MapLibre does the same
  through its feature index); features without ids can repeat in box queries. `querySourceFeatures` reads every
  feature of the source's tiles under held regions, once per tile, clipped, as MapLibre does.
- **Layer events** run one `queryRenderedFeatures` per pointer event for all listeners of its type (the union of their
  layers), one per distinct `tolerancePixels` so a listener's tolerance never widens another's. A source disposed
  during a query answers nothing instead of failing the others. Pointer moves keep one query in flight and query the latest move next; a `pointerout` meanwhile
  discards the answer. `pointerenter` / `pointerleave` track, per listener, whether the pointer was over its layers.

Deviations from the brief:

- **No flatbush dependency.** A tile holds at most a few thousand features per source layer; a fixed grid over the
  tile (with its buffer) answers a point query with a handful of candidates and costs nothing to depend on.
- **No worker-side id → tiles index for feature-state.** W3 already keeps, on the main thread, the exact map from
  feature key to loaded buckets (built from each bucket's `featureStateKeys`), which is what a state change needs to
  pick regions to redraw. A second index in the worker would duplicate it, so W3's stays.
- Queries are asynchronous (MapLibre's are synchronous): the features live in the worker. Layer listeners therefore
  run after the DOM event; `preventDefault` there is too late, and the docs say so.
- Line and circle candidates are looked up within 128 map pixels of the query: a data-driven half width beyond
  that (not known until the feature is read) can be missed near its edge.

Not supported yet: custom layer types (plugins), icons, raster sources and draped layers answer nothing;
hover does not follow a camera move under a still
pointer (as in MapLibre).

| Check (`?fixtures&map=vector&hover`, SwiftShader; correctness only) | Result |
| --- | --- |
| `queryRenderedFeatures` at Lake Kawaguchi's screen position | `water-hover` (transparent) and `water`, id 1, "Lake Kawaguchi", a Polygon |
| at East Road 6, `tolerancePixels: 3` | `road` above `road-casing`, both "East Road 6" |
| real mouse click on the lake | the `click` listener for `water`, `road`, labels gets `[water 1]` only |
| hover, then leave | feature-state `hover` true, cursor `pointer`, `pointerenter` with lake 1, lake 0.15 % pink; then false, cursor restored, `pointerleave`, blue again |
| whole screen, `layers: ['water']`; `querySourceFeatures('fixture', { sourceLayer: 'water' })` | lakes 1, 2, 3 |
| point query round trip | 1.7 ms average (worker hit test and message, CPU-only machine) |
| Unit tests | 33 new: point in polygon with holes, line half width and tolerance, circles, line offset, label boxes, clipping, grid order, screen box outline across the antimeridian, worker order (labels first, top layer first), hidden layers, ring tiles, `layers` / `filter` / bad filter, de-duplication with state, label re-layout after a style change, `querySourceFeatures`, overlay tile choice and antimeridian columns, visible regions only, layer events (scoping, enter / leave, one query in flight, tolerance per listener, cleanup), hover state (cleared on dispose), cursor, a whole globe inside a box |

![hover](map-vector-query-hover.png)

### GeoJSON sources, clustering and line gradients (W2)

`geojson` sources draw like vector sources: in a style (`data` as an object or a URL), at runtime with
`addSource`, or from the app with `GeoJsonSource` / `<GeoJsonSource>` (inside `<MapStyleSource>`, holding the
`<StyleLayer>`s that read it). `setData` replaces the data and `updateData` changes features by id (MapLibre's
`GeoJSONSourceDiff`); `getClusterExpansionZoom`, `getClusterChildren` and `getClusterLeaves` answer from the worker.

- **One source interface in the worker.** `worker/tileProviders.ts` defines `VectorTileProvider` (decoded tiles
  shaped like `@mapbox/vector-tile`'s, plus zoom range and attribution) and `TILE_PROVIDER_FACTORIES` maps a style
  source type to its factory: `vector` wraps the existing fetchers (XYZ, TileJSON, PMTiles), `geojson` is
  `worker/geoJsonSource.ts`. The per-tile pipeline (filters, tessellation, labels, feature-state, plugins) is
  unchanged and reads both the same way; a GeoJSON tile has one layer (`_geojsonTileLayer`, MapLibre's name) that
  every layer of the source reads whatever its `source-layer`. W7 and W14 add raster and image sources as providers.
- **Tiling as MapLibre does**: geojson-vt (shapes) or supercluster (points, `cluster: true`), both ISC, with
  MapLibre's defaults converted to this renderer's 4096-unit tiles: `buffer` 128 px, `tolerance` 0.375 px, `maxzoom`
  18, `clusterRadius` 50 px, `clusterMaxZoom` = `maxzoom` − 1, `clusterMinPoints` 2. `clusterProperties` compile to
  supercluster `map` / `reduce` with the style-spec expression engine, as MapLibre's worker does. The source
  `filter` runs before tiling. `promoteId` goes through the processor's existing promotion; feature-state keys of
  GeoJSON sources have no source layer.
- **Data changes are style commands**, so they share W3's ordering, batching and replay: `setGeoJSONSourceData` (the
  style-spec `diff` emits it, so `setStyle` with new data no longer reloads), `updateGeoJSONSourceData` and
  `setSource` (add, or replace while layers keep reading it) are runtime-only. Data objects are kept by reference on
  the main thread (no JSON clone; `snapshot()` still copies), and changes run one after another in the worker.
- **Only regions near the change redraw.** The worker answers each data change with `rebuiltAreas`: rectangles of
  the old and the new data (`setData`), of the changed features before and after (`updateData`), or of the whole old
  and new data when clustered (a cluster sits inside its points' box, so this is exact without tracking clusters).
  The overlay rebuilds tiles overlapping them, each tile widened by the buffer at its own zoom (by the cluster
  radius when larger, since supercluster pads tiles by it) (`tileOverlapsWithMargin`), and F1 redraws the regions drawing those tiles in place. Deviation from the brief: no
  global `invalidate`; raw-tile caches are dropped per source and nothing is fetched again.
- **Cluster queries** go through `MapStyle.querySource`: the first overlay whose backend is ready answers, after every
  change made before the call (queued behind the microtask that hands changes to the overlays, and behind a pending
  `setStyle`).
- **`updateData` cost.** Each diff is applied up to three times on the main thread (the `GeoJsonSource`, the
  `MapStyle` document, and the processor's document on the inline backend), so `applyGeoJsonDiff` keeps the id
  index of the list it returns and the next diff on that list reuses it: lookups cost O(changes), and only the copy
  of the feature list is O(features). Feature-state on a geojson source ignores `sourceLayer`, as in MapLibre (once the source is in the style: a state set with a `sourceLayer` before that keeps it, so leave `sourceLayer` out for geojson sources).
- **`line-gradient`** (with `lineMetrics`): geojson-vt adds `mapbox_clip_start` / `mapbox_clip_end` to each clipped
  line. The ramp is sampled 256 times per layer and zoom (MapLibre's texture width) and cached; `ShapeBuilder`
  splits the line into pieces of at most 1/128 of its progress and colours every vertex, so the gradient continues
  across tiles with no shader change and no extra vertex attribute. Deviation from the brief: no gradient lookup in
  the line shader; colours are baked like every other line colour. Without line metrics the layer draws with
  `line-color` and warns once.
- **Feature queries** (W4, merged first) read GeoJSON sources too: a style layer's tile layer is the source's single
  layer, state keys have no source layer, and GeoJSON tile features answer `bbox()` and `toGeoJSON()` like decoded
  vector tile features.
- React: `<GeoJsonSource>` mounts its children only once the source is in the style, so their `addLayer` finds it,
  and removes the source a microtask after unmounting, once its layers are gone (React unmounts parents first). A
  source still read by the style's own layers stays with its last data.

Not supported yet: `updateData` on URL data (the main thread does not hold it), `getData`, clustering lines and
polygons (dropped, as in MapLibre), and `line-gradient` with `line-dasharray`.

| Check (`?fixtures&map=vector&geojson`, SwiftShader) | Result |
| --- | --- |
| WebGPU, WebGL2 and StrictMode | magenta area, red-to-cyan route, a cluster of 12 labelled `12`, lone stations; at 6 km the cluster splits into 2, 2, 4, 4 |
| A new `data` prop | the area moves east; the route and clusters are unchanged |
| `setData` 20 km from a close view | 0 of 16 detailed regions in view redrawn (50 of 66 held regions are coarser ancestors spanning both places) |
| `updateData` on the clustered source, cluster query with a wrong id | regions redrawn; the worker's error states the fix |
| Unit tests | 31 new: feature queries on a GeoJSON source, diffs, ids and `promoteId`, bounds across the antimeridian, buffer margins, tiling, URL data, source filter, clusters with `clusterProperties`, expansion zoom, leaves and children, changed areas for `setData` / `updateData` / clustered, failed URLs, gradients across tiles, `GeoJsonSource` options, replacement, `setStyle` and removal, `update` after `updateData`, query order behind `setStyle`, MultiPoint clusters, cluster-radius margins |

![GeoJSON sources](geojson-sources.png) ![clusters close up](geojson-clusters-close.png)

### Raster, hillshade and colour relief layers (W7)

Styles with `raster` and `raster-dem` sources draw `raster`, `hillshade` and `color-relief` layers, in style order
with the vector layers (satellite under roads, relief under labels). `RasterTileSource` also gained `tileJsonUrl`
and `{-y}`.

- **Sources**: `raster` and `raster-dem` are providers in W2's `TILE_PROVIDER_FACTORIES` (`createRasterTileProvider`
  in `worker/tileProviders.ts`: bytes, no features), on the vector fetchers of `worker/tileSources.ts`: XYZ `tiles` (now with
  `{-y}`, `{quadkey}` and `{bbox-epsg-3857}`), TileJSON `url`, and `pmtiles://` archives of PNG, JPEG, WebP or AVIF
  tiles. `tileSize` (default 512, MapLibre's), `bounds` and `encoding` come from the style, else its TileJSON.
  The overlay requests a source's tiles at `level + log2(512 / tileSize)` and none outside its `bounds`. A layer
  reading a source of the wrong kind is skipped and does not load the source.
- **Decoding in the worker** (`raster/rasterTiles.ts`): raster tiles become `ImageBitmap`s (straight alpha, no colour
  conversion, as the imagery compositor's tiles), transferred. Raster-dem tiles are decoded to Float32 elevations
  with MapLibre's unpack factors (Terrarium, Mapbox Terrain-RGB, `custom`). Deviation from the brief, which put
  the decode on the GPU: the CPU decode is exact (no filtering of packed bytes), unit-testable, what MapLibre does
  in its worker, and reusable by terrain from raster-dem (W8).
- **Paint in the worker, per zoom** (`raster/rasterLayers.ts`): each layer type is a handler in
  `RASTER_LAYER_TYPES` (source type + `evaluatePaint`), not a branch. Paint is evaluated at zooms 0 to 24 as the
  background is, already in shader terms: MapLibre's hue-rotation weights, saturation and contrast factors,
  hillshade's low-zoom slope boost (`2^((15 − z) × f)`), lights padded as MapLibre pads them. A colour relief
  ramp is read from the compiled `interpolate` or `step` expression's stops (a step becomes stop pairs 1 cm apart),
  evaluated with `elevation`, and resampled past 256 stops.
- **Drawing** (`raster/RasterLayerRenderer.ts`): each raster layer is a draw group of its own in the region pass.
  `raster` layers draw one quad per tile with MapLibre's colour maths (brightness mixed in sRGB, then decoded).
  For DEM layers, each region builds an **elevation field** once per source: (E) the covering tiles' pixel
  centres copied into an R32F grid (every `stride`-th pixel, a power of two so the region fits its resolution,
  with a one-texel border), then (D) a HalfFloat texture of east slope, south slope (metres per metre, Sobel over
  the ground step, corrected for latitude), elevation and coverage. Hillshade and colour relief sample D
  bilinearly through a 64-bit-computed mapping, so a pixel's slope does not depend on which tile or region it
  falls in: **no seams at tile or region edges**. A ring of neighbour DEM tiles 0.02 tiles deep feeds the border.
  The data passes write through `fragmentNode`: the `colorNode` path clamps negative slopes.
- Hillshade: all five `hillshade-method`s (standard, basic, combined, igor, multidirectional with up to 4 lights),
  exaggeration, accent, shadow and highlight colours, as MapLibre's shaders. Colour relief: binary search in a
  ramp texture of up to 256 stops.
- Not done: `hillshade-illumination-anchor: 'viewport'` is read as `map` (on a globe the screen's up turns with
  the camera); a light tied to the atmosphere's sun was not built; `raster-fade-duration` is ignored (regions
  redraw in place); a style's raster-dem source shades the drape and does not raise the terrain (terrain from
  raster-dem tiles is `RasterDemSource`, W8, below).
- Caches and failures: compressed raster tiles stay in the worker (64 MB LRU, cleared by `invalidate` and source
  removal), so a paint change decodes them again without fetching; it redraws only the regions drawing that
  layer's source. A tile that is not an image (an error page answered with 200) is skipped with one warning per
  source, and the region's other layers still draw. `RasterTileSource` ignores a TileJSON's `minzoom` and `bounds`.
- Known differences, not measured against MapLibre: elevation is stored as half float in the field, so colour
  relief band edges are exact to about 2 to 4 m above 2,000 m; the low-zoom hillshade boost uses the map zoom,
  where MapLibre may use the DEM tile's zoom (one deeper for 256-pixel DEM tiles), so 256-pixel DEM hillshade may
  look slightly softer or stronger than MapLibre's at low zoom.

| Check (`?fixtures&map=relief`, Terrarium DEM of the fixture heights with round hills; SwiftShader) | Result |
| --- | --- |
| 2D at Fuji, WebGPU and WebGL2 | imagery checker on 60 % of the view under colour relief and hillshade, primary roads and labels on top; same numbers on both backends |
| 3D at Fuji | raster layer, relief and hillshade drape on terrain; no errors or warnings |
| Hillshade alone (`?map=hillshade`), 2D, WebGPU and WebGL2, and on the globe from 150 km | no seam column or row: the check (a column whose step beats its neighbours' on 30 % of rows) does find the terrain's own faint seam at 90° W, so the views avoid it |
| Unit tests | 21 new: DEM encodings, raster decoding, worker raster cache and undecodable tiles, paint factors, slope boost, colour relief ramps (interpolate, step, constant, resampling), per-zoom summaries and lights, draw groups, processor raster tiles (TMS `{-y}`, TileJSON metadata, PMTiles raster, 404s, wrong source kind), URL templates, TileJSON for `RasterTileSource`, elevation field grids |

![relief](map-relief-2d.png) ![hillshade](map-relief-hillshade-seams.png)

## 3D buildings (W12)

`fill-extrusion` layers stand in 3D on the terrain (`MapStyleSource` `extrusions: '3d'`, the default;
`'draped'` keeps the old flat footprints). Skill: `skills/3d-buildings`.

- **Tiles.** `Extrusions` (`src/vector/extrusions/`) picks tiles with W6's `CameraTilePyramid`, as screen labels
  do, only for sources with extrusion layers and within a layer's zoom range. Tiles past the source's `maxzoom`
  overzoom; one data tile is requested per source and pyramid tile (`e:` bucket keys). An old tile stays drawn while
  a tile overlapping it is not ready, so zooming never leaves a hole and never draws two tiles over the same ground.
- **Worker meshes.** `processExtrusionTile` evaluates height, base (clamped to the roof), colour and opacity at the
  tile's zoom and the next; `ExtrusionBuilder` clips each polygon to the tile square (no walls along cut edges),
  builds walls with outward normals and roofs with earcut, bakes the vertical gradient into vertex colours, and
  writes positions in the tile centre's east-north-up frame (`highPrecision`: the mesh matrix carries the ECEF
  origin) plus Web Mercator positions for the flat map. `fill-extrusion` layers leave the draped pass.
- **Memory.** A processed tile's meshes are made once and live as long as it in the tile cache (`BuiltTiles`), shown
  again without work when the tile comes back. The page lets go of their vertices once uploaded (`releaseUploadedArrays`),
  all but the elevations; another renderer has none of them, so its tiles are processed again (from the worker's raw tiles).
- **Terrain.** Each tile reads `terrain.sampleElevation` on a grid (4 to 32 cells, about 40 m) under a per-frame
  budget (1024 reads, 1 ms); a building takes the lowest of its footprint's corner and centre samples, so on a slope
  it sinks in uphill instead of floating downhill. A tile shows after its first complete pass. When the terrain's drawn tiles change
  (`Terrain.visibleTilesVersion`: finer tiles, or a new `exaggeration`) it reads the ground again, at most once a
  second, and the terrain counts as loading until it has (so `idle` means buildings stand on the terrain as drawn);
  points with no terrain under them (off the screen) are retried every 500 ms after full passes. Heights are read as
  drawn, so buildings follow the terrain's `exaggeration`. The elevation is a vertex attribute, uploaded only
  when it moves by more than 5 cm.
- **Shading.** `MeshStandardNodeMaterial` lit by the scene's lights (the atmosphere's sun), so aerial perspective
  hazes buildings like the ground. Translucent layers draw a depth prepass then colour with `LessEqual` and no depth
  write (MapLibre's approach): only the front-most surface blends. On the flat map the morph (`enableFlatMorph`,
  shared with `FlatMapPlugin`) unrolls them, heights grow by the Mercator scale factor, and they are shaded by
  MapLibre's default light, unlit.
- **Zoom.** Heights and opacity interpolate in the shader between the tile's zoom and the next by the camera's
  zoom, so a style growing buildings from 0 at z14 to full height at z15 grows them smoothly.
- **Terrain reads on tile edges.** W8's nearest-triangle fallback in `TerrainHeights` could answer from a skirt
  wall, whose float32 bottom edge sits a hair off the tile's edge, so reads on terrain tile edges came out metres low.
  Walls are now told apart by shape (area against their longest edge) rather than by an absolute area.
- **Camera zoom over high ground.** `Earth` now measures the camera's zoom and the tile pyramid from the ground
  under the screen centre, not the ellipsoid: on the fixture's 3900 m plateau a top-down view asked for no tiles
  before. Labels use the same correction.

Deviations from the brief and from MapLibre:

- Data-driven heights interpolate between integer zooms (the tile's and the next), not along the expression's own
  stops; tiles towards the horizon read zoom+1 at most.
- The style's root `light` is not read on the globe (the sun lights buildings); `fill-extrusion-pattern` draws with
  the colour, `fill-extrusion-translate` is ignored, and a colour that changes with zoom is read at the tile's zoom.
- Feature queries hit the footprint on the ground, not the 3D shape.
- A building's ground is the minimum of five samples on a grid of up to 32 cells per tile, not the exact footprint.
- Fade by zoom is the layer's `fill-extrusion-opacity` by zoom plus the `minzoom` cut, as MapLibre (no extra fade).

Not supported yet: hit-testing the 3D shape, `fill-extrusion-pattern`, `fill-extrusion-translate`, the style `light`.

| Check | Result |
| --- | --- |
| Unit tests | `test/extrusions.test.ts`: box walls and roof orientation, heights and zoom deltas, clipping to the tile, courtyard walls, vertical gradient, ring clipping, building elevation on a grid, filling unknown grid points, processor tiles and summary, bucket keys; `cameraTilePyramid.test.ts`: deeper tiles over a plateau |
| Browser (`?fixtures&map=buildings`, SwiftShader) | pitched: 33 tiles (z15, z17, z19), 40 building pieces, every building at 3899.95 to 3900 m on 3900 m ground (checked within 1 m), red buildings cover 5.5 % of the screen against 0.84 % draped |
| | top-down 16 tiles, flat map 12 tiles, with the atmosphere at dusk, WebGL2 and StrictMode: buildings drawn, no `MapStyleSource:` error |
| Frame cost | main-thread `updateMilliseconds` 1.3 to 3.6 ms on SwiftShader while tiles and elevations load; one draw per layer and tile (two for translucent layers) |
### Terrain from raster-dem (W8, part 1)

```tsx
<Terrain><RasterDemSource url=".../terrarium/{z}/{x}/{y}.png" encoding="terrarium" maximumZoom={15} /></Terrain>
// vanilla: new Terrain({ sources: [new RasterDemSource({ url, encoding: 'terrarium' })] })
```

How it works (`src/tiles/RasterDemTerrainPlugin.ts`, `src/tiles/dem/`):

- **A tile set like quantized-mesh's.** The plugin hands 3DTilesRenderer an implicit Web Mercator quadtree: zoom 0
  plus two polar caps under the root, children added when a tile parses (kept when it unloads, like a static tile
  set). Tiles carry region volumes (heights fitted on parse; children start from the parent's, widened by a quarter
  of its range) and Cesium's heightmap geometric error (a quarter of the tile's width over its 65 samples, the width
  taken at its latitude nearest the equator), with error target 2 as quantized-mesh. So tile selection, fades,
  imagery, the label height sampler and the flat map work unchanged: nothing else in the pipeline knows the terrain
  came from a raster.
- **Mesh building in a worker** (`dem/rasterDemWorker.ts`, built as `dist/terrain-worker.js`): the tile's bytes are
  transferred, decoded with `createImageBitmap` + `OffscreenCanvas` (exact bytes), unpacked with W7's
  `demUnpackFactors` / `decodeDemPixels`, then a 65 × 65 grid uniform in Web Mercator is sampled bilinearly at pixel
  centres, converted to ECEF in double precision, normals taken from neighbouring vertices, skirts (as long as the
  geometric error, as quantized-mesh) hung along the ellipsoid normal on all four edges. Positions come back as float32
  relative to the tile's centre, transferred. `createWorker: null` builds on the main thread; a worker that fails to
  load (a bundler that does not follow `new URL(…, import.meta.url)`, a CSP) only fires `onerror` later, so the
  builder keeps a copy of each request's bytes until it is answered and builds the pending tiles on the main thread
  then (3DTilesRenderer never retries a failed tile: without this the globe would lose its terrain for good).
- **Deeper than the data.** At `maximumZoom` the tile's encoded bytes are kept (64-entry LRU); its descendants read a
  part of the same raster (served from the kept bytes by the plugin's `fetchData`: no request) until a cell spans a
  pixel: two extra levels for 256-pixel tiles, three for 512. Deviation from upstream's `TerrainRGBMeshPlugin`
  (3d-tiles-renderer 0.5.4 has one): it displaces a flat mesh on the GPU through classic-material `displacementMap`,
  which node materials, our imagery UVs, the flat map's CPU `positionFlat`, raycasts and the label sampler cannot
  read. CPU meshes keep all of those exact.
- **Missing tiles.** A tile the server lacks (404 or 204: `maximumZoom` set past the server's last zoom, outside its
  `bounds`) would fail and, under REPLACE refinement, open a hole. The plugin's `fetchData` fetches the tile itself and
  on 404 walks up to the nearest ancestor the server has (or a kept raster), serves its bytes, and remembers the
  stand-in: the tile then reads that ancestor's raster like a tile past the data, and its children need no request.
  One warning per zoom names the `maximumZoom` to set.
- **Poles.** Web Mercator stops at ±85.05°. Each cap is a ring grid (8 rings × 128 columns) from the edge to the pole,
  following the zoom 0 raster's edge row, rising or falling evenly to the row's mean at the pole, with a 3 km skirt
  along its edge so finer tiles never open a gap. On the flat map the caps collapse onto the edge of the square.
- **Seams.** Neighbouring tiles sample their own edge pixels, so shared edges can differ by about a pixel's step (the
  shading shows a faint line on steep slopes). Each tile's skirt is the longer of its geometric error and three times
  the steepest half-pixel step along its edges, so a crack never opens, even past the data where the skirt would
  otherwise halve each level while the step stays a source pixel. Tiles on the edge of Web Mercator hang 3 km skirts
  towards the caps, whichever side is higher. Upstream stitches neighbour borders into each texture; that needs the
  neighbours loaded and was left for later. Height reads straight down a seam could slip between two tiles' float32 edges:
  `queryTerrainElevation` now falls back to the tile mesh sampler when its raycast misses, and that sampler takes the
  nearest triangle within 1e-4 barycentric when a point falls a hair outside all of them (and skips triangles over half
  a turn wide: on zoom 0 and the caps, antimeridian vertices can come back on either side).
- Heights are used as ellipsoidal heights, while these tiles hold heights above sea level: up to about 100 m off true
  WGS84 heights (the geoid). Not supported yet: TileJSON `bounds` and `minzoom` (tiles outside are requested, then
  stood in for), cancelling a worker task when its tile is aborted, counting kept rasters (64, about 5 MB) in
  `memoryBudgetBytes`. Exaggeration: part 2, below.

| Check (`?fixtures&terrain=dem`: Terrarium tiles of the quantized-mesh fixture's heights; SwiftShader) | Result |
| --- | --- |
| Heights at a 7 × 7 grid over 2.4° (677 m of relief), from 400 km | all 49 read; worst error against the fixture function 1.8 m (quantized-mesh fixture: 4.6 m) |
| Pitched view, WebGPU and WebGL2 | imagery checker drapes on 76 % of the view, same on both backends; terrain credit shown |
| North pole from 6,000 km | closed: no black at the centre (without the caps, a black disc of 85.05°–90° shows: the check can fail) |
| 2D at 80 km | morph settles, checker on 96 % of the view |
| Unit tests | 16 new: surface grid and skirt winding, pixel-centre sampling, tile bounds, overzoomed tiles matching their ancestor's vertices, skirts lengthened by edge steps, polar caps, geometric errors, source validation, plugin tile set, region fitting, children, kept rasters, ancestors standing in for missing tiles, TileJSON, decode errors, worker failing to load |

![raster-dem terrain](dem-terrain-pitched.png) ![north pole](dem-terrain-north-pole.png)

### Terrain exaggeration (W8, part 2)

```tsx
<Terrain exaggeration={1.5}>…</Terrain>   // vanilla: terrain.exaggeration = 1.5
```

- **Shader.** `FlatMapPlugin` already converts every vertex to geodetic on load (for `positionFlat`); it now also
  stores `heightOffset`, the vertex's height along the ellipsoid normal in the mesh frame (12 bytes a vertex; it shares
  one interleaved buffer with `positionFlat` and `terrainSurface`, so the three take one of WebGPU's 8 vertex buffers). The
  shared `positionNode` adds `heightOffset × (exaggeration − 1)` on the globe and `(flat z + mesh flat centre z) ×
  (exaggeration − 1)` on the map, from per-draw uniforms. At 1 the lift is 0 times the offset: positions are bit for
  bit unchanged (the precision check stays exact). Works for any terrain source, so quantized-mesh terrain gets it too.
- **Selection and culling.** `EarthTilesRenderer` scales each region volume's heights after 3DTilesRenderer builds it
  (`preprocessNode`) and after terrain plugins refit it on parse (`parseTile`); a change refits every tile (a
  traversal, no reload). The flat map's region boxes scale alike. Tile `region`s keep the data's heights, so readers
  of the data (the label sampler) stay exact.
- **Reading heights.** Raycasts go through 3DTilesRenderer's `raycastTile` hook: `FlatMapPlugin` tests each mesh
  through a copy of its positions with the offsets applied, built once per exaggeration value (lazily, only for
  tiles whose volume the ray crosses on the accelerated path). So `queryTerrainElevation`, `unproject`, pointer events
  and controls read the ground as drawn. `Terrain.sampleElevation` (labels, markers) adds `(exaggeration − 1)` times
  the interpolated vertex heights to the sampled chord, as the shader draws it (not height × exaggeration, which would
  scale the chord sag too). Label occlusion rays, the label cache and the controls' camera floor scale with it.
- **Cost of a change.** Drawing is a uniform, but each new value traverses every tile to refit volumes and raycasts copy
  the tiles they test, so the skill advises sliders and short transitions, not a per-frame animation. Below 1 the
  skirts shrink with the heights.
- Deviation from the brief: none in substance. Normals are not steepened (slopes are lit as unexaggerated);
  a TSL normal tweak could follow if it looks flat at high values.

| Check (`?fixtures`, exaggeration 2 then 1; SwiftShader) | Result |
| --- | --- |
| Raster-dem terrain: 7 × 7 grid of heights | all 49 read; worst error against 2 × the fixture 3.5 m (1.8 m at 1) |
| Quantized-mesh terrain: same grid | 5.6 m at 2 (4.6 m at 1) |
| Flat map, raster-dem | 3.5 m at 2, 1.8 m at 1 |
| Changing the prop | the relief redraws (11 to 13 % of pixels change), same `Terrain` object (no reload), no errors |
| Unit tests | 4 new and one extended: height offsets, raycast against exaggerated ground (2, 0.5) naming the tile mesh, sampler agrees with the raycast, flat boxes scaled, volumes refit and restored with value checks |

![exaggeration 2](terrain-exaggeration.png)

![3D buildings on the fixture peak, pitched](buildings-pitched.png)
![the same, lit by the atmosphere's sun and hazed](buildings-atmosphere.png)

## Plugins (W17), part 1: the plugin core and 3D SDF shapes

Design: `handoff/plugin-system-design.md` in the project files (reviewed by Romain; he chose 3D raymarched
shapes as the first example). This part needs nothing from the vector path, so it landed before the style layer
types and render passes.

- **Plugin core** (`src/plugins/`). `EarthPlugin` is `{ name, apiVersion, install(context), uninstall?, inspect? }`;
  `earth.addPlugin` / `removePlugin`, `earth.plugins`, `<Earth plugins>` (installed in a layout effect, so it
  survives StrictMode) and `usePlugin`. The `PluginContext` records every call (`onUpdate`, `addObject`,
  `trackLoading`, `addEventListener`, `onDispose`) and undoes them in reverse order on removal. An async
  `install` holds `idle`; a rejection removes the plugin and fires `pluginerror`. `onUpdate` is timed per
  plugin in `earth.inspect().plugins`, with one warning over 1 ms on average. `PLUGIN_API_VERSION = 1`.
- **`earth.createGeographicAnchor(position, { headingDegrees })`**. The terrain is never moved to a flat
  position: `FlatMapPlugin` blends each vertex in the shader. So an `Object3D` must be blended the same way,
  every frame: position (globe ECEF to the flat position on the nearest world copy), rotation (east-north-up
  to the flat frame) and scale (to `view.scale × mercatorScaleFactor(latitude)`), so it keeps its size against the
  terrain away from the morph anchor. `Earth.update` does it after `view.update`.
- **Scene helpers.** `createLocalCameraPositionNode()` (the camera in the object's frame, 64-bit on the CPU,
  per object), `depthFromViewZ(viewZ)` (three's `viewZTo…Depth` picked from `reversedDepthBuffer` /
  `logarithmicDepthBuffer`), `createFlatMapEmissionNode(colorNode, view)` (flat terrain's unlit emission).
- **Example plugin** (`apps/playground/src/sdf/`, `?sdf`). A box mesh drawn with back faces; the shader finds
  the box entry backwards from the exit point (slab method), sphere-traces a TSL distance function with a
  tolerance of one pixel's footprint and a per-object step cap (64), writes the hit's depth, and takes its
  normal from a tetrahedron gradient for `MeshStandardNodeMaterial`, so the atmosphere's sun and sky light it.
  One material per distance function; size, colour and steps are per-object uniforms. Only small numbers reach
  the GPU: the view-space hit is `positionView + (modelViewMatrix · vec4(hit − exit, 0)).xyz`.

Not done from the design: over-relaxed sphere tracing and `alphaToCoverage` edges (simple tracing is enough for
the example), exact pointer hits (they hit the box), shadows on terrain (from outside its box, see Object shadows), and
shapes on world copies other than the one next to the camera.

| Check (`?fixtures&sdf`, a shape half buried in the fixture peak; SwiftShader) | Result |
| --- | --- |
| Near, atmosphere off | renders (0.11 % orange pixels); nothing below the ground line. Without `depthNode`: 0.06 %, the box's underground back faces hide the shape's lower visible part, so the check can fail |
| Near (3 km) and far (40 km), atmosphere on | lit orange near (red − blue 98); hazed far (red − blue 37) |
| Flat map | on its spot (orange at its projected centre), emits its colour, not black |
| WebGL2 fallback | same pixel count as WebGPU |
| StrictMode (`?strict`) | the plugin is removed and installed again at mount: same shape, one pipeline, no error |
| Unit tests | 22 new: lifecycle and undo order, duplicate and version errors, failed sync and async installs, `onUpdate` frames and errors, loading and `idle`, `inspect` JSON, anchors on the globe, with heading and on the flat map (same place as `toScenePosition`, flat axes, map scale), 64-bit local camera, an async install settling after a StrictMode remove, removal from inside `onUpdate`, anchors disposed with their plugin, flat-map distances away from the reference point |

![SDF shape with the atmosphere](sdf-shapes-atmosphere.png) ![SDF shape on the flat map](sdf-shapes-2d.png)

## Plugins (W17), part 2: custom style layer types

A style layer whose `type` a plugin registers (`context.registerStyleLayerType`, kept in `earth.styleLayerTypes`)
is drawn by it in every map style source, at its place in the style. The worker evaluates, the main thread draws.

- **Registry to worker.** `Earth.setTerrain` hands the registry to the terrain's `ImageOverlayPlugin`, which hands
  it to each `MapStyleOverlay` (as it hands the compositor). Types reach the worker as plain descriptors (property
  specifications, module `href`, reach). Layers compile against them with the style specification's own
  `normalizePropertyExpression`, so expressions, `feature-state` and `global-state` work. A layer of an unknown
  type is listed in `summary.missingLayerTypes` and warned about once, naming the type.
- **Late registration.** A new `layerTypes` worker message recompiles the layers and drops the processed buckets
  of the affected sources, keeping the raw tiles; regions redraw in place. Changes are serialised in the worker
  (a module still importing cannot overwrite a later change) and coalesced per task on the main thread.
- **Draw order.** A custom layer gets a draw group of its own (`assignLayerOrder`), so its render order
  `group × 10 000 + tile` places it exactly between the built-in layers around it.
- **Material tier** (`geometry: 'fill' | 'line' | 'circle'`): the built-in `ShapeBuilder` tessellates, and each paint
  property becomes a vertex attribute (`paint0`… : colours as 4 normalised bytes, numbers as floats);
  `geometryInput` feeds widths, offsets and radii. One material per type per overlay.
- **Geometry tier** (`worker: { moduleUrl, exportName }`): the worker `import()`s the module once per descriptor
  revision (the inline backend does the same on the main thread) and calls its `WorkerLayerTypeFactory` with a
  `host` (`classifyRings`, `earcut`, `clampReach`, `isInsideTile`, `TILE_EXTENT`). Its output is validated
  (attribute lengths, identifiers, indices) and transferred. A module that fails to load skips its type with a
  warning naming the URL.
- **The `sdf-glow` example** (`apps/playground/src/styleLayers/`): one quad per segment from its worker module, the
  capsule distance computed per pixel, so the halo is exact at any region resolution; drawn with maximum blending
  into the offscreen target, so joins and overlaps never double up.
- **Reach and clipping.** Region ring tiles reach `max(labels, maximumReachPixels)`; ring tiles draw labels and
  the layers with reach. Layers without reach keep the tile-square clip.
- **Offscreen layers.** The region pass is split at each offscreen layer: what lies below into the multisampled
  scratch, the layer into a region-sized half-float target with `max` or `add` blending (one/one factors, which
  WebGPU requires for min/max), then the target composited over the scratch (sampled at `screenUV`), and on.

| Check (`?fixtures&map=vector&glow`, 15 km above the fixture roads; SwiftShader) | Result |
| --- | --- |
| `sdf-glow` (worker module, offscreen maximum) | 11 % magenta pixels; glow beside primary roads, none beside minor ones (the filter applies); crossings do not double up |
| `striped-fill` (built-in fill, own shader) | both stripe blues in the lakes, 563 alternations; stripes keep 5 px at every zoom |
| WebGL2 fallback | the same pixel counts as WebGPU |
| Installed after the style loaded, then removed | nothing before; glow and stripes after; nothing after removal; no tile fetched again either time |
| Unit tests | 9 new: registry validation and undo, material tier (per-vertex paint, own draw group), worker module tier (attributes, reach clamp), filters, missing types then late registration without refetching, ordered changes, a module that does not load |

![Custom style layer types: glow and stripes](style-layer-types.png)

Not done from the design: per-bucket constants for zoom-only paint (every paint property is per vertex), line
progress for the material tier (needs W2's `lineMetrics`), reach per zoom (the type's maximum is used), and typed
`<StyleLayer>` paint props for custom types.

## Plugins (W17), part 3: render passes and draped layers

- **`EarthRenderPipeline`** (`src/core/EarthRenderPipeline.ts`, vanilla) builds a three `RenderPipeline`'s output
  from the scene pass's colour and depth in three stages: `scene` → `radiance` (after aerial perspective and the
  sky, linear HDR; the scene colour without an atmosphere) → `display` (after `renderOutput`; the built-in FXAA is
  a registered pass that runs last, on an 8-bit target as before). The output is rebuilt in a microtask when
  passes, the atmosphere or the antialiasing change, so an `install` that registers several passes rebuilds once;
  never per frame. What a build allocated (`disposeOnRebuild`) is freed by the next one.
- **React.** `EarthRenderPipelineHost` plugs it into `useRenderPipeline`, which keeps owning the pipeline and the
  scene pass. `<Atmosphere>` mounts it as `AtmosphereRenderPipeline` did (`renderPipeline={false}` still leaves
  the pipeline to the app). Without an atmosphere, `<Earth>` mounts one only while passes are registered and no
  child claims the pipeline (`<Atmosphere>`, `<EarthRenderPipelineHost>`, `useClaimRenderPipeline()`;
  `<Earth renderPipeline={false}>` opts out), so plain maps keep rendering the scene directly. The host frees
  its targets one task after unmount, after `useRenderPipeline`'s deferred release, so a last render cannot
  allocate them again. The output is pixel-identical to before: the four `map` screenshots
  differ only in the atmosphere status text.
- **`context.registerRenderPass({ name, stage, order, build })`** returns a remover, undone with the plugin, into
  `earth.renderPasses`. `earth.inspect().renderPasses` lists each pass with `active`, `timing` (`fused` for pure
  node passes, `unavailable` for passes that own targets: v1 has no GPU timestamp queries yet) and the error of
  a build that threw (that pass is skipped). `order` must be finite; FXAA is appended after the sorted passes,
  so it stays last.
- **`context.registerDrapedLayer({ id, bounds, draw })`** returns `{ invalidate(bounds?), remove() }`. Each layer
  becomes a `DrapedLayerOverlay` in the terrain's `ImageOverlayPlugin`, ordered above every imagery overlay
  (imagery now counts its order below a fixed base, so imagery added later stays under it). Regions draw through
  the `ImageryCompositor` queue and budget (`preload`, `waited`, `recomposition`). A region outside `bounds`
  holds a 1 × 1 render target that is never drawn (new GPU textures start zeroed); `invalidate` resizes it in
  place when it enters or leaves the bounds, so terrain materials keep the same `Texture`. `draw` gets the
  region's Mercator range, bounds, zoom and a 64-bit `project` into a camera spanning the region. The
  compositor resets autoClear, MRT and the clear colour after each custom draw, so one layer's state does not
  leak into the next job.
- **Draped layer costs, as measured in the code.** Imagery sources and draped layers share the terrain shader's
  10 layer slots; registering past them throws with the fix. Bounds do not keep a layer off tiles: upstream
  builds every overlay's UVs on the CPU for every tile whether or not `hasContent`, and the shader samples every
  layer, so tiles outside get a 1 × 1 texture and no draw, never no layer (`hasContent` false would also freeze
  bounds at load time). Registering or removing a layer recompiles every terrain material and rebuilds every
  loaded tile's UVs: register at install, leave it in place, and change content with `invalidate`. A region
  resized by `invalidate` makes the tile set recount its memory.
- **Two terrain-material bugs this exposed**, both from adding an overlay after the first compile (any imagery
  layer added at runtime had them too): the overlay and fade wrappers each replaced `material.defines` with a
  spread copy, which turned the other's `LAYER_COUNT` / `FEATURE_FADE` accessor into a plain value (its setter
  never ran again); and the per-layer-count colour nodes are parameterless `Fn`s with equal cache keys, so even a
  new colour node kept the old program. The wrappers now copy property descriptors, and the layer count is part
  of `customProgramCacheKey`. A resized render target also kept its old binding until its texture version
  changed: `resizeTarget` sets `needsUpdate`.

| Check (`?fixtures&effects=late`, 20 km above the fixture peak; SwiftShader) | Result |
| --- | --- |
| Visual identity (`map` checks before and after the move to `EarthRenderPipeline`) | 0 pixels differ with the atmosphere off; with it on, only the status text (rows 579–591) |
| Vignette (display) and highlight lift (radiance), installed at runtime | corners 23 % darker (58.8 → 45.2), the middle unchanged; both `fused`; with the atmosphere, `fxaa` reported last |
| Selection glow | nothing before a selection (0 regions drawn); `select` marks 44 of 166 held regions; 45 regions drawn, glow at the place above the imagery; moving it clears the old place (23 regions left drawn) |
| Plugins removed | the plain image again (corner brightness equal), no pass or layer left |
| WebGL2 fallback | the same pixel counts as WebGPU |
| Full browser suite | 157 assertions pass (128 before, 29 new) |
| Unit tests | 23 new (render pass registry and pipeline stages, rebuild coalescing, resources, plugin undo; draped layer registry, overlay regions, bounds, resizing, ordering above imagery; the wrapper accessor fix) |

Not done from the design: GPU timing of passes that own targets (reported `unavailable`), a normals buffer
(left out on purpose), and draped layers that animate (static by design: motion belongs in passes or objects).

**Background composite compile.** When the passes change, `EarthRenderPipeline` keeps the output shown untouched (the
scene as it was when the inputs changed) and draws the new output each frame into a pixel of its own (`drawPending`),
so its composite (the frame's largest shader) compiles in the background: compiled at once, it blocked the page for half
a second or more on an integrated GPU. Rebuilding the output shown instead, with both in one output, would set its
composite up again: compiled again, or nothing on screen meanwhile.

**Source components from packages (W17, part 4).** Terrain and imagery sources were open interfaces, but a package
could not ship a `<MySource>` component: the layer contexts were internal. `@earthkit/globe/react` now exports
`useRegisterTerrainSource(source, componentName)` and `useRegisterImagerySource(source, componentName)`, the same
registration the built-in source components use (registration order, `<Name> must sit inside <Layer>` outside one).
Unit tests: 4 new (registration and removal for both layers, a new instance replacing the old, the error outside them).

## Plugins (W17), part 5: symbol effects

The design's slot for SDF text and icon effects (section 9), now that labels facing the viewer exist (W6).

- **`context.registerSymbolEffect({ name, shade })`**, kept in `earth.symbolEffects` and handed down like the style
  layer types (`Earth` → `Terrain` → `ImageOverlayPlugin` → `MapStyleOverlay` → `ScreenSymbols`). `shade` is a TSL
  function from `{ distance, edge, haloEdge, pixelWidth, fillColor, haloColor, isIcon, scale, standardColor }` to
  a straight-alpha linear colour; the library still applies the label's fade, the layer's opacity and the flat
  map's luminance, so an effect cannot break fades. Colour icons are not shaded.
- **Picked per layer by style metadata**: `"metadata": { "react-three-earth:symbol-effect": "neon" }` on a `symbol`
  layer. Metadata is the specification's place for extensions, so the style still validates and renders in
  MapLibre. A name no plugin provides draws the standard look with one warning naming the layer and the effect.
- **Draw order kept.** One material per effect per source, built on first use. A tile whose labels all use the
  standard look stays one draw; otherwise its triangles split into consecutive runs per material (geometry
  groups), so layers still draw in style order. Registering or removing an effect, or a `setStyle` that changes
  a layer's metadata (MapLibre's diff leaves metadata out, so `MapStyle` copies it over), regroups the tiles
  already drawn: no tile is processed again. Detached from the earth (terrain swaps, StrictMode), the materials
  are kept and nothing is warned. A `shade` that throws or returns no node draws the standard look, with an
  error naming the effect, instead of failing the frame.
- **Limits.** An effect draws inside each glyph's quad, which reaches the distance field's padding (3 px of a
  24 px font): wider glows are cut. Draped labels (`symbols: 'draped'`) keep the standard look; their text
  meshes carry no layer per vertex yet. Per-feature effect parameters beyond the style's colours and halo
  width are left for later (a `paint` specification like style layer types', without a version bump).

| Check (`?fixtures&map=labels&neon=late`, 40 km, pitched; SwiftShader) | Result |
| --- | --- |
| Before the plugin | standard towns, no neon; one warning naming `town-label` and `neon` |
| Installed at runtime | green text (0.56 % of pixels) with a magenta outline (2.8 %); the same 36 towns placed; no tile processed |
| Removed | the standard look again (text pixels as before), the warning once more |
| WebGL2 fallback | the same shares as WebGPU |
| Unit tests | 10 new: registry, plugin undo, metadata lookup, draw runs, one draw without effects, groups in style order, one material per effect rebuilt when registered again, materials kept while detached, the missing-effect warning, metadata taken from `setStyle` |

![Neon town labels from a symbol effect plugin](symbol-effects.png)

## Heatmap layers (W11)

MapLibre `heatmap` layers, with every paint property and `heatmap-density`. The plugin design (W17, section 11)
proposed heatmap as the first real plugin; it is built on the same seams, as a **built-in layer type** rather than a
plugin, because `heatmap` is a MapLibre type (plugins cannot take those) and its properties are the style
specification's own.

- **Worker.** `getBuiltInLayerTypes()` adds `heatmap` to every processor's loaded layer types, with the style
  specification's `paint_heatmap` / `layout_heatmap` instead of converted plugin definitions, so expressions,
  validation and `['heatmap-density']` work as in MapLibre. Its tessellation is a `WorkerLayerType`, the plugin worker
  API (`src/vector/heatmap/heatmapWorker.ts`), run in-process instead of imported by URL. Per point (every vertex,
  as MapLibre's circle buckets), one quad as wide as the kernel reaches (`radius × √(−2 ln(ZERO / (w · i · G))) / 3`,
  MapLibre's formula), carrying the centre, the weight and the radius. Points in the tile's buffer are skipped
  (`host.isInsideTile`): densities add, so a point two tiles draw would count twice.
- **Summary.** Per heatmap layer: its `heatmap-color` ramp at 256 densities (premultiplied sRGB bytes), and
  `heatmap-opacity`, `heatmap-intensity` and the reach in pixels per integer zoom. The reach is the radius times the
  kernel's extent for that zoom's weight × intensity, at most 512 px; a radius or weight read from the features
  reaches the full ring (512 px).
- **Main thread** (`HeatmapLayers`, one per overlay). The type's definition goes through the custom layer path of
  W17 part 2 unchanged: `offscreen: { blending: 'additive' }` into the overlay's half-float layer target, then a
  composite at the layer's place in the order. Two per-layer hooks (`prepareDraw`, `prepareComposite`, internal)
  set the intensity of each draw at the region's zoom and point the composite at the layer's ramp row (one atlas
  texture, 256 × layers) and opacity. The fragment shader evaluates `w · i · G · exp(−4.5 d²)` with `d` the distance
  in radii at the region's zoom; buckets are processed at the region's level (overzoomed ones too), so quad size
  and shader agree.
- **Reach.** Region rings widen by the largest heatmap reach at the region's level (labels already reach half a
  tile, so radii under 128 px cost nothing more); ring tiles draw their own points into the region.

| Check (`?fixtures&map=vector&heatmap`, two layers over GeoJSON points; SwiftShader) | Result |
| --- | --- |
| Seamless across a tile edge (2D, 40 km): the colour step across a z8 tile edge against the step 6 px beside it | 22.1 against 24.7. With ring tiles left out on purpose: 56.9 against 37.5, and the cut is visible |
| WebGL2 fallback (half-float blending) | the same red, heat and magenta pixel shares as WebGPU (0.0157, 0.0737, 0.0014) |
| 3D, pitched, terrain | the heat drapes on terrain; 3.8 % heat pixels |
| Per-layer ramps | the second layer draws in its own magenta ramp at 0.8 opacity |
| Unit tests | 8 new: kernel values and extent against MapLibre's formula; quads per owned point, buffer points skipped, data-driven weight and radius, reach clamp, overzoomed tiles; ramp, opacity, intensity and reach per zoom; `setPaintProperty`; per-layer draw and composite values, the ramp atlas kept across equal summaries |

![Heatmap layers: default ramp across a tile edge, magenta ramp](heatmap.png)

Limits: the radius is in map pixels at the region's zoom (draped, like line widths), not screen pixels, so on a
pitched globe far kernels are smaller, and the heat steps when regions change level (radius, intensity and opacity
are taken at integer zooms). Heatmap layers are not queryable, as in MapLibre. Kernels are cut at one tile (512 px),
which starts near a 400 px radius at a weight × intensity of 1.

## Map controls (W10)

Headless controls (`src/controls/`, `src/react/controls.tsx`), skill `map-controls`. The library draws no buttons and
ships no CSS for them: apps draw their own from state, and the playground's styled set (`apps/playground/src/controls/`)
is the example.

- **Structure.** `MapControl<State>` is the base: `getState()` (a new object only when something changed, so React's
  `useSyncExternalStore` takes `subscribe` and `getState` as they are), `subscribe(listener)`, and the actions. The earth
  is a constructor option. A control listens to the earth only while it has a listener (`attach` on the first, `detach`
  after the last), so construction has no side effect and React can build it in a `useMemo`. Each hook
  (`useNavigationControl`…) wraps the vanilla class of the same name and adds `…ButtonProps` objects (type, `aria-label`,
  `title`, `onClick`, `aria-pressed`…) to spread on the app's own buttons.
- **Controls.** `Controls({ container })` is an unstyled `<div data-earthkit-controls>` that stops
  `pointerdown`, `click`, `dblclick`, `contextmenu`, `wheel` and `touchstart`, so a press on a control never starts a map
  gesture or a map `click`. The React `<Controls className style>` renders its children as HTML in it through `useDomRoot`
  (contexts bridged, so the hooks and `<Marker>` work inside). The attribute also marks map UI for `GeolocateControl` and
  cooperative gestures.
- **State.** `NavigationControl` (zoom by `camera.zoomTo`, summing calls made during the ease; compass rotation, tilt and
  a CSS transform from the `rotate`/`pitch` events, `north`; `visualizePitch` resets pitch too), `ScaleControl`
  (`computeScaleBar`, MapLibre's 1-2-3-5 steps, from `getGroundResolutionMetersPerPixel` on `move`/`zoom`; width rounded
  to whole pixels), `GeolocateControl`, `FullscreenControl`, `ViewControl` (`earth.setView`, follows `earth.view.mode` on
  the `update` event, `viewchange` event for apps that keep `<Earth view>` in state). Labels come from `ControlsLocale`.
- **Geolocate.** Statuses `off | waiting | tracking | background | error`. The state carries `userLocation` (`{ position, accuracyMeters, timestamp }`) and
  `accuracyDiameterPixels` (accuracy over metres per pixel at the centre); the app draws the dot and circle (the
  playground uses two `<Marker>`s, the circle `pitchAlignment: 'map'`). "The user took the map" is a `pointerdown`, `wheel`
  or `touchstart` on the container outside `[data-earthkit-controls]` (a `movestart` check was dropped because viewport
  resizes, the iPhone address bar and the view morph also fire it). A lost fix keeps the status before it and restores it on
  the next fix; `trackuserlocationend` pairs with every `trackuserlocationstart`. A denied Permissions API state or a code-1
  error disables it. A one-off request answered after `stop` is ignored.
- **Phone.** iPhone Safari has no element Fullscreen API, so `FullscreenControl` covers the page with an inline
  `position: fixed; height: 100dvh` (the previous inline style is put back on exit; Escape leaves), or reports
  `available: false` with `unsupported: 'hide'`. 44 px targets and safe-area insets are now the app's CSS (the playground
  has them). Not tested on a real iPhone yet.
- **Not done.** `TerrainControl` (needs W8 exaggeration), zoom limits in the state, compass dragging.
- **Checks.** `test/mapControls.test.ts` (scale rounding, compass maths, subscription, every control's state and actions
  against a stub earth); browser check `map controls` drives the playground's buttons: zoom in/out, compass reset, view
  toggle, scale, geolocate (granted position near the fixture peak), fullscreen, and a 390 px touch context with 44 px
  buttons (`controls-desktop.png`, `controls-phone.png`). Terrain loading changes the zoom (measured from the ground), so
  the check waits for `earth.idle` before measuring.

## Keyboard and accessibility (W15), part 1

The map works with a keyboard and a screen reader (`src/core/KeyboardControls.ts`, `src/core/EarthControls.ts`,
`src/react/EarthControls.tsx`, `src/view/ViewMorph.ts`), skill `map-controls`.

- **Map region.** `EarthViewControls.attach` gives the element it listens to `tabindex="0"`, `role="region"` and
  `aria-label` (`label`, default "Map"), as MapLibre's canvas container. The element's own values come back on `detach`;
  an app's own `tabindex` is kept (3DTilesRenderer sets -1 when there is none, which kept the map out of the tab order).
- **Keys.** `KeyboardControls` (owned by `EarthViewControls`, `<EarthControlsKeyboard>`): MapLibre's bindings, from the
  pure `keyboardAction(press, steps)`. Arrows `panBy` 100 px, `+` / `-` zoom 1 level (2 with `Shift`), `Shift` + left /
  right turn 15°, `Shift` + up / down tilt 10°, clamped to the view's tilt limit (80° on the globe, the flat map's
  `maximumTiltRadians`). Every press goes through `earth.camera.easeTo` (0.3 s, ease-out), so it stops other animations,
  honours `prefers-reduced-motion`, and fires the camera events. Quick zoom, turn and tilt presses add to the running target (like
  `NavigationControl`; arrows pan on from the camera, as MapLibre); a held key (`event.repeat`) starts from the camera instead, or holding `+` would race ahead. A
  press stops the pointer controls' inertia first. Keys with `Ctrl` / `Alt` / `Cmd`, keys in form fields inside the map
  and keys during a morph are not applied (during a morph the key is still taken, so arrows do not scroll the page).
  The binding table is a protected `actionFor`, the seam for other bindings.
- **Double-click zoom.** 3DTilesRenderer 0.5.4 already zooms in on a double click or double tap (`enableDoubleTapZoom`);
  `<EarthControlsDoubleClickZoom>` exposes it for both views.
- **Reduced motion.** `ViewMorph.setMode` switches at once for `prefers-reduced-motion` users unless
  `{ essential: true }`, as camera animations already did.
- **ARIA audit of W9 and W10.** Markers, popups and controls already had names, `aria-expanded`, `aria-pressed` and
  focus handling; axe-core found nothing to fix in them. The playground's viewport meta blocked page zoom
  (`maximum-scale=1, user-scalable=no`, a WCAG failure); it is gone (the map's own `touch-action: none` keeps pinches on
  the map, and iOS ignores the setting anyway).

Changed from the brief: double-click zoom was already there upstream, so it is a prop rather than new code. Cooperative
gestures and box zoom move to part 2, to keep this pull request small and leave touch input untouched here.

Not supported yet (part 1): no live-region announcement of the view after a key press;
keyboard zoom, like `NavigationControl`, is not clamped to the pointer controls' distance limits (camera zoom limits
belong in `EarthCamera`); `<Earth>` has no prop for `essential` on the morph (use `useEarth().setView`).

| Check | Result |
| --- | --- |
| Unit tests | `test/keyboard.test.ts`: every binding and modifier, editable targets, presses adding up during an ease and held keys starting from the camera, tilt clamped, nothing while disabled, detached or morphing, region attributes set and restored, an app's `tabindex` kept, double-click zoom switch, the morph switching at once under reduced motion unless essential |
| Browser (`keyboard and accessibility`, SwiftShader) | `Tab` reaches the map, a region named "Map" around the canvas |
| | right arrow pans east 0.065° at zoom 10, `=` zooms +1.00, `Shift` + right turns 15.0°, `Shift` + up tilts 10.0°, two `-` zoom −2.00, the page does not scroll |
| | a double click zooms in 1.7 levels |
| | axe-core 4.10 (WCAG 2.2 A and AA) finds no violation with the controls and markers, nor with a popup opened from the keyboard; markers faded behind terrain are left out (their fade is the point) |
| | with `prefers-reduced-motion`, the view button switches to 2D with no in-between morph frame |

## Keyboard and accessibility (W15), part 2: box zoom and cooperative gestures

`src/core/BoxZoom.ts`, `src/core/CooperativeGestures.ts`, both owned by `EarthViewControls` (`<EarthControlsBoxZoom>`,
`<EarthControlsCooperativeGestures>`), skill `map-controls`.

- **Box zoom.** A capture `pointerdown` listener on the controls' element (it runs before 3DTilesRenderer's own
  listener there, whatever the order of registration) takes `Shift` + left drag with a mouse or pen, draws a DOM box,
  and on release eases (`camera.easeTo`, so reduced motion is honoured) to the ground under the box's centre, zoomed
  by `log2(min(viewport / box))` on each side (`boxZoomLevels`, as MapLibre's `fitScreenCoordinates`), keeping heading
  and pitch. Measured on screen, it holds when the map is turned or tilted, where a longitude-latitude fit (the first
  version) under-zoomed by up to a level. When the centre is sky, it fits the box around nine ground samples instead
  (`boundsAroundPositions`, antimeridian-aware). Under 3 pixels it is a click; `Escape` or leaving the window cancels.
  The click the release fires is swallowed (it would be a map `click`). Only on the map itself: a `Shift` + press on
  a marker, popup or control stays theirs. On by default, as in MapLibre. It replaces 3DTilesRenderer's `Shift` + left
  drag rotation; the right button still rotates. `GeolocateControl` now listens for user input in the capture phase
  (ignoring presses on controls), so a box zoom also stops following the user.
- **Cooperative gestures.** Off by default. A capture `wheel` listener stops wheel turns without `Ctrl` / `⌘` before
  the pointer controls see them, without `preventDefault`, so the page scrolls. For touch, `TouchGestures` already
  listens on the window in the capture phase, sees every finger, and takes the gesture over at the second finger
  (the controls get a synthetic `pointerup` for the first). So cooperative mode only stops every touch `pointerdown`
  from reaching the pointer controls (one finger never drags, and the finger handed back after a pinch never drags
  either; draggable markers, popups and controls keep their touches, a plain marker's tap still opens its popup),
  sets `touch-action: pan-x pan-y` (after the controls' `none`) so one finger scrolls the page, and cancels
  `touchstart` / `touchmove` with two touches so the page neither pans nor zooms then. Two-finger gestures run
  through the same `TouchGestures` code as before; with the option off nothing changes for touch.
- **Hint.** A `role="status"` overlay with `aria-live="polite"`, created when the mode turns on (a live region must
  exist before its text changes), shown for 1.5 s and emptied when it fades (no stale text for screen readers, and
  the next hint is announced again); texts in `CooperativeGesturesLocale`, `⌘` on Apple platforms.

Changed from the brief: no pointer-move filtering for touch (the first idea); stopping `pointerdown` at the element is
enough because `TouchGestures` sees fingers on the window first.

Not supported yet: box zoom by touch (MapLibre has none either); the sky fallback samples nine points, so a pole
inside the box can be cut off; one-finger double-tap zoom in cooperative mode; a
finger that has already started scrolling the page keeps scrolling when the second lands (the browser owns it).

| Check | Result |
| --- | --- |
| Unit tests | `test/gestures.test.ts`: bounds around points, across the antimeridian, too few points; sample points; box zoom fits the ground under the box and hides the drag from the pointer controls; plain, right-button and touch drags pass through; tiny box, `Escape`, disabled and mid-morph do nothing; wheel and touch decisions; plain wheel not prevented and hidden from the controls with a hint that fades; `Ctrl` + wheel passes; touch `pointerdown` stopped, mouse passes; one-finger `touchmove` not prevented (hint), two-finger prevented; off changes nothing and turning off restores `touch-action` |
| Browser (`box zoom and cooperative gestures`, SwiftShader) | `Shift` + drag of a 200 × 120 px box on 1000 × 640 zooms by log2 5 = 2.32, centred on the box, heading kept, box removed, no map `click` |
| | cooperative: a plain wheel zooms 0 with the hint shown; `Ctrl` + wheel zooms +0.41 |
| | cooperative on a 390 px phone (CDP touch events): one finger moves the map 0° with the hint; two fingers spreading zoom +1.78 |
| | default on the phone: one finger still pans (0.13°), two fingers zoom +2.18, no hint |

## Attribution

Every source can carry a credit, and a control shows them all (`src/core/attribution.ts`, `src/controls/AttributionControl.ts`,
`src/react/AttributionControl.tsx`).

- **Sources.** `RasterTileSource`, `QuantizedMeshSource` and `MapStyleSource` take `attribution` (a string or an array)
  and extend `AttributionTracker`, which gives them `getAttributions()`, `setAttribution()` and
  `addAttributionListener()`. A changed React `attribution` prop calls `setAttribution` instead of rebuilding the source,
  so credits never reload tiles.
- **Plugin seam.** Collection works on a structural interface, `AttributionProvider { getAttributions(); addAttributionListener?() }`,
  not on source classes. `TerrainSource` and `ImagerySource` extend `Partial<AttributionProvider>`, so a custom source
  opts in by adding the method (or by extending `AttributionTracker`). `Terrain` and `Imagery` forward their sources.
- **Earth.** `earth.getAttributions()` returns the de-duplicated strings, terrain first, then imagery layers in the order
  added, sources in order within a layer. Duplicates are matched after trimming and collapsing whitespace. Earth is a
  three `Group`, so the `attributionchange` event is three's own `EventDispatcher` (typed through `EarthEventMap`). It
  fires on `setTerrain`, `addImagery`, `removeImagery`, when a source changes its attribution, and when a `MapStyleSource`
  finishes loading.
- **Style metadata.** `MapStyleProcessor` puts `summary.attributions` together in the style's source order: a style
  source's own `attribution` wins over its TileJSON's; a PMTiles archive's metadata `attribution` is read only when the style gives none. pmtiles does not cache that
  JSON block, so the fetcher keeps the bytes of its first read (offset 0, 16 KiB) and answers later ranges inside them from
  memory: the metadata costs no extra request unless it lies past the first 16 KiB, in which case it is one range request
  after the header. A failure is ignored. Only sources a drawn layer uses, with a working fetcher, are credited. `MapStyleOverlay` reports it through its new `onLoad(summary)` option,
  and the source's `attribution` option is added to it. 
- **Sanitising.** `parseAttribution(html)` is a small tokenizer that returns `{ text, href? }` segments and needs no DOM,
  so it is unit-tested in Node. Only `<a href>` with an absolute `http(s)` URL (after decoding entities and removing the
  control characters browsers ignore) becomes a link; every other tag is dropped but its text kept, apart from
  `<script>`, `<style>`, `<iframe>` and similar, whose content goes too. Parsing is linear (sticky regex, 100 KB of pathological tags in a few ms) and each entry is capped at 2048 characters. Attributes other than `href` are never read.
  Entities decode to plain text and are not parsed again. The control builds text nodes and `<a>` elements
  (`target="_blank" rel="noopener noreferrer"`) and never uses `innerHTML`. App-provided strings take the same path.
- **Control.** Headless since the controls went headless: `AttributionControl({ earth, container?, compact?,
  customAttribution?, locale? })` is a `MapControl` whose state holds `entries` (each credit parsed into segments, the
  same array while the credits do not change), `visible`, `compact`, `expanded`, `textVisible` and the labels. `compact`
  true or false forces the mode; undefined is automatic, compact while the container is under 640 px wide (a
  `ResizeObserver` follows it while subscribed; the rule is the pure `resolveCompact`). `appendAttribution(element,
  entries)` builds text nodes and links for vanilla apps. React: `useAttributionControl` (state, `groupProps`,
  `toggleButtonProps`), `<AttributionText>`, and `<AttributionControl className style>`, which renders the group, the
  text and the "ⓘ" toggle as unstyled HTML through `<Controls>`. No `<style>` is injected any more (so no
  `style-src 'unsafe-inline'` is needed); the playground's `mapControls.css` places it bottom-right.

Deviations from the brief: the sources' `attribution` accepts an array as well as a string; `Earth.getAttributions()`
needs sources to expose an optional change listener (`addAttributionListener`) next to `getAttributions()`, so the
event fires when a style loads; `MapStyleSource` appends to, rather than replaces, what the style declares; the
control takes the `earth` and `container` in an options object (the brief left the constructor's shape open).

| Check | Result |
| --- | --- |
| Unit tests | collection, de-duplication, order, events, the style, TileJSON and PMTiles metadata, sanitising (script, `javascript:` and encoded variants, event attributes, nesting, entities, malformed tags) |
| Browser, `?fixtures` | OSM link with `target` and `rel`, terrain first, bottom-right; compact with the button at 400 px and expands on click; a style's source attribution appears after the style loads |

### Markers and popups (W9)

HTML markers and popups, MapLibre-style, on the globe and the flat map (`src/core/Marker.ts`, `src/core/Popup.ts`,
`src/core/ScreenOverlay.ts`, `src/core/markerLayout.ts`, `src/react/Marker.tsx`, `src/react/Popup.tsx`,
`src/react/domRoot.tsx`).

- **API.** Vanilla `Marker` and `Popup` (three `EventDispatcher`s) with `addTo(earth, container)`, and React `<Marker>` and
  `<Popup>`. A `<Popup>` anywhere inside `<Marker>` attaches to it through context and opens on click, Enter or Space;
  everything renders in the marker's element, with a fallback pin that CSS shows only while it is the sole element. `<Popup>` outside a marker points at a position, follows the pointer (`trackPointer`) or
  is controlled with `open` and `onClose`. Markers take `heightMeters` (a number, or `'terrain'`, the default), `anchor`,
  `offsetPixels`, `rotationDegrees`, `rotationAlignment` and `pitchAlignment`, `draggable`, `occludedOpacity` and a
  `label` for screen readers.
- **React content.** React Three Fiber's reconciler cannot hold DOM nodes, so the content of each marker and popup renders
  in its own `react-dom` root, with an `its-fine` context bridge: `useEarth`, `useMarker` and the app's own contexts work
  inside it.
- **Placement.** Every marker and popup of an earth shares one `ScreenOverlay`, which listens to the new Earth `update`
  event, fired at the end of `earth.update`, so the DOM is placed from the camera, morph and tiles of the frame that draws
  (no lag behind the map). The overlay gives each frame a budget of 4 terrain raycasts, spent on terrain height reads
  (`heightMeters: 'terrain'`) and occlusion tests, served round robin from where the budget ran out (a unit test
  checks 100 markers all get theirs). Each marker re-checks at most every 250 ms, and only when the scene changed
  (camera, morph, tiles loading); a check that had to wait asks for a frame, for `frameloop="demand"`: when its interval runs out, or at once
  when only the budget was short.
  Hidden markers spend nothing.
- **Visibility.** `'visible'`, `'occluded'` (faded to `occludedOpacity`) or `'hidden'` (behind the camera or the globe's
  horizon). Terrain occlusion runs only on the globe at rest: on the flat map the tiles are moved on the GPU, so the meshes
  the raycast sees do not match what is drawn.

Changed from the brief:

- The CSS is injected once per document and themed with CSS variables (`--earthkit-marker-color`,
  `--earthkit-popup-background`, `-color`, `-shadow`, `-radius`, `-padding`, `-font`), like `AttributionControl`,
  instead of a separate CSS export to import. What places them is found by data attributes (`data-earthkit-marker`,
  `-popup`, `-markers`); the look sits on the classes and `defaultOverlayStyles: false` on the Earth turns it off.
- `anchor` defaults to `'bottom'` for the default pin and `'center'` for an element or content of your own.
- A popup on a marker opens beside the marker's box (`popupPointOnBox`), so it clears any pin or content size, instead of
  a per-anchor offset table.
- New Earth `update` event (see above), so markers are placed in the frame that draws.
- Terrain occlusion only on the globe at rest (see above).
- `onClose` fires only when the user closes a popup, never when `open` turns false or the component unmounts, and a
  popup's close-on-click listens in the capture phase, so clicking marker B closes A before B opens: the usual
  "one selected popup" state works.
- Focus: a popup opened from its marker takes focus; one the app opens takes it only when its content has a control;
  a pointer-tracking tooltip never does. `closeOnClick` closes only on clicks on the map (canvas or markers), not on
  controls or other popups. With `<Popup open>` on a marker, a marker click calls `onOpen` (`marker.togglePopupOnClick`).
- Each React root renders into a fresh `display: contents` host per effect run, so StrictMode never puts two roots on one
  element (a browser check runs the markers under `?strict`).
- A popup on a marker restores focus to the marker when it closes (a press on the map can keep the marker from taking
  focus), and `aria-expanded` follows it.
- A shared `containerPosition` helper (`holdContainerPosition`, `releaseContainerPosition`) makes a static container
  `position: relative` for markers, popups and now `AttributionControl` too.

Not supported yet: wheel over a marker in a vanilla container that is not inside the controls' element does not zoom;
occluded markers still take clicks; no clustering (draw thousands of places as W2 / W6 symbols, not DOM).

| Check | Result |
| --- | --- |
| Unit tests | `test/markers.test.ts`: anchors, offsets and transforms, popup side and placement beside the marker's box, rotation and tilt with the map, marker lands on `earth.camera.project` in the same update, hidden behind the globe and the camera, shared layer per container, focus and labels, popup open and close (Escape, map click, drag, camera move), pointer tracking |
| Browser (`?fixtures&markers`, SwiftShader) | the pin on the 3900 m hill reads a terrain height of 3899.99 m |
| | a marker buried under the hill (height 0) is `'occluded'` at opacity 0.2 |
| | over 41 frames of camera motion, the pin's transform differs from `earth.project` by at most 0.66 px (whole-pixel rounding, 0.71 px at worst) and the DOM element's tip by 0.66 px |
| | hidden from the far side of the globe |
| | the popup opens on click above the pin (gap 0 px, centred within 1 px) with focus inside; `Escape` closes it and returns focus to the marker |
| | dragging 80 px moves the pin 80 px, fires one `dragend`, and moves the camera 0 m |

## Atmosphere: design notes

What the atmosphere's source comments point to: the reasons, sources and measurements behind its classes. The doc
comments keep what an app needs; the rest is here.

### Aerial perspective and the depth buffer

`AerialPerspectiveNode` reads the scene camera given to it, never the renderer's: inside a post-processing pass the
renderer draws a full-screen quad with its own camera. It works with standard, reversed and logarithmic depth buffers.
Use a reversed one: a standard float depth buffer with a far plane at 1e8 m resolves distances from orbit only in steps
of hundreds of kilometres, and the haze bands.

Geometry over the sky (`AerialPerspectiveNode.overSky`): geometry that writes no depth (transparent faces, screen
labels) leaves premultiplied colour over the cleared background (alpha 0), with its coverage in alpha: it goes over the
sky, not under it. So do the multisampled edges of opaque geometry, such as the planet's limb: hazed as far away as the
nearest neighbouring geometry, they blend into the haze beside them. A scene background colour (alpha 1) covers the
sky.

### Aerial perspective volume

`AerialPerspectiveVolume` follows Hillaire 2020, "A Scalable and Production Ready Sky and Atmosphere Rendering
Technique", §5.4: 32 × 32 cells across the screen, each with 32 depth slices spaced quadratically out to
`AERIAL_PERSPECTIVE_VOLUME_RANGE_KILOMETERS`, holding the light scattered in and the transmittance. Filling it costs
32 768 evaluations of the model, where the full-screen pass would make one per pixel; each pixel then reads four filtered
taps instead of the model's lookups and coordinate maths.

The slices are laid side by side in one 2D texture per quantity (1024 × 32, half floats), filled in one draw with two
outputs, so WebGL2 and WebGPU fill and read it the same way. It is refilled once per frame for the camera (`update`),
from `AtmosphereContext.getAerialPerspective`, so the model, the ellipsoid mapping and the sun are the same as the exact
path's. Only perspective cameras.

On an M4 (2880×1800, low views with the horizon, frames of 4.5 to 5.4 ms) it saves 0.5 to 0.6 ms; pixels differ by 6/255 at
most on the terrain, after tone mapping. In the same views 4× MSAA costs 0.5 ms on top of FXAA, and dropping FXAA instead leaves the edges
jagged.

### Atmosphere composite cost

The full-screen composite (`AerialPerspectiveNode` and what follows it: tone mapping, dithering) was about 1.0 ms of an
M4's 1080p frame, and on SwiftShader as long as the terrain example's scene pass. What made its shader large, and what
changed (WGSL of `?example=earth&fixtures`, then the terrain example, which turns the volume on):

| | earth: WGSL, texture reads, `exp` | terrain |
|---|---|---|
| before | 232 KB, 81, 175 | 269 KB, 96, 181 |
| the volume's fill no longer inlined | same | 227 KB, 80, 175 |
| one haze lookup for geometry and for what lies over the sky | 169 KB, 55, 120 | 164 KB, 54, 120 |
| the Moon's haze reuses the sun's transmittance | 142 KB, 47, 114 | 137 KB, 46, 114 |
| the fog takes each exponential once | 140 KB, 47, 50 | 135 KB, 46, 50 |

- **The volume's fill ran in the composite.** `AerialPerspectiveVolume` is made while the composite builds (its first
  reader's `setup`), and its fill's `toVar` went onto the current TSL stack, the composite's: every pixel evaluated the
  whole fill and threw it away. A `VarNode` made directly is not stacked. Any node a pass makes in another's `setup` with
  `toVar`, `toConst` or `If` lands in that pass's shader the same way.
- **One haze lookup.** The geometry's branch and the sky's (for what the scene drew there without depth, hazed at the
  nearest geometry beside it) each held the fog and the exact aerial perspective. Each branch now only fills
  `pixel.haze` (the light, the distance, the fog's and the air's weights, whether it reads the volume), and `hazeLight`
  runs once after them. The sky's own fog, at its own distance, stays in its branch.
- **The Moon's haze.** `getHaze` looked the segment up twice, for the sun and for the Moon, each with the transmittance and
  its fallback integration (nine steps). Only the scattering lookups depend on the light:
  `getSkyRadianceToPoint(...).radianceFromLight` reuses the rest.
- **The scene's colour** was sampled in each branch that read it; it is read once at the top.
- **Fog.** `integrateFog` took exp() of each segment's end height and transmittance twice (as the end of one segment and the
  start of the next); they are carried over.

Output: the screenshots of `earth`, `terrain`, a sunset, the night side, the stars, `weather` foggy and overcast, `labels`
and light shafts (`?fixtures`, fixed `?time`), and `shapes`' see-through tower against the sky (which takes the haze over
the sky), match the code before within run-to-run noise: identical where two runs of the old code are (terrain, labels,
stars, light shafts, the tower), 2/255 at most on the night side as between two old runs, and in the views that change
between runs (the sea's waves, some tile edges) differences of the same size and in the same places as between two old runs.

On SwiftShader at 640×400, alternating runs on a shared machine: the composite took 330 and 441 ms per frame before, 249 and
251 after (terrain), 417 and 359 before, 273 and 239 after (earth). SwiftShader runs a branch that no pixel takes: hiding the
sky's branch behind a uniform that is never true kept its cost, so there its time follows the shader's size, and the
gains on a GPU, which skips such branches, will be smaller. They come there from warps on the horizon (sky and ground in
one warp ran both lookups) and from a smaller shader. Not measured on a GPU yet. Left as they are: the night sky's terms
(already behind uniform branches: stars, Moon, airglow, moonlight), the light shafts and the height fog (uniform branches
while off), and the refraction's exp() of the camera's altitude (one per sky pixel, uniform).

### Ellipsoid mapping

`correctPositionForEllipsoid` moves an Earth-centred position radially so that its distance from the centre minus
`bottomRadiusMeters` equals its height above the ellipsoid: the Bruneton model's planet is a sphere, the world's is an
ellipsoid. Exact on the ground, at every latitude and from any camera altitude; above the ground the radial height
differs slightly from the geodetic height (at 45°: 6 cm at 10 km, 2 m at 400 km, 27 m at 20 000 km, far above the
atmosphere where it no longer matters). The mapping also tilts the local vertical from the ellipsoid normal to the
radial direction (up to 0.19°); directions must be rotated to match (`getEllipsoidToAtmosphereRotation`).

### Atmosphere light node

Why `AtmosphereLight` is a light node rather than a `DirectionalLight` whose colour the CPU updates: a CPU colour would
be one value for the whole view, and the sky irradiance would need a light probe re-fitted every frame. A light node
reads the lookup textures where each vertex is (so mountains are brighter than valleys at sunset; see "Atmosphere light
per vertex") and works with any
node material that uses the standard lighting model (`MeshStandardNodeMaterial`, `MeshPhysicalNodeMaterial`, ...), so
terrain tiles need no custom material. three r187 binds light classes to node classes with `Light.registerNode()` (the
renderer-wide `renderer.library.addLight()` is deprecated).

The sky reflection (`AtmosphereLightNode.skyReflection`) feeds the lighting model's indirect specular term, which
applies the Fresnel and roughness weighting, as for an environment map. A matte surface sees the whole sky: the
irradiance spread over the hemisphere (divided by π). A glossy one sees the sky along its mirror direction: water turns
orange at sunset and pale towards the horizon. The sun's disc is left out: the light's direct term draws its glint
(dimmed by the sun shadows, which are the clouds on the same path, from the fragment towards the sun). What stands in
the sky (`earth.skyLayers`: clouds) shows in the mirror direction over the atmosphere's sky (`skyThroughLayers`, from the
atmosphere's sky layer map), so a sea under broken cloud mirrors the clouds rather than a clear blue.

### Atmosphere light per vertex

`AtmosphereLightNode` splits `getSunAndSkyIlluminance` in two (`AtmosphereContext.getIlluminanceFacingUp` and
`getSkyIlluminanceOnNormal`): what depends on the point alone (the sunlight after the air, the moonlight, the skylight on a
surface facing up, the overcast's share, the ellipsoid's normal and the altitude) is looked up in the vertex stage
(`getIlluminancePerVertex`); per pixel there remain the sky's tilt by the normal (`(n·up + 1) / 2`, the clear and the overcast
sky are both linear in it), the sun shadow map, the object shadows and the mirror reflection. Terrain tiles have 65 × 65
vertices, so on screen the light is interpolated over a few pixels.

Traps met on the way:

- `toConst()` adds its node to the current TSL stack. Built inside `setupDirect`, the model's constants (`clampToGround`, the
  sky's `clearSky`) landed in the fragment shader even with every result in a varying: the irradiance lookups stayed per
  pixel. The lookups now run in one `Fn` (its own stack) whose result is the sun's varying and which assigns the others
  (`varyingProperty`); the sun carries them because every lit shader reads it.
- Interpolated linearly, the sun at 1–2° reddened less between vertices a few kilometres apart (fixture terrain at 30 km:
  per vertex 6–10/255 bluer over a whole tile): transmittance is exponential in the air mass. The sun's varying holds its
  base-2 logarithm (floored at 2⁻⁶⁰, far under the moonlight), which brought that to the noise.
- Extrapolated past a silhouette (MSAA shades edge pixels at their centre), the logarithm's exponential flared: the sun's
  varying is sampled at the centroid.
- Every lit shader pays the interpolants: WebGPU guarantees 16 vec4 between the stages, WebGL 2 15, and a vec3 takes a whole
  one. With three (sun, sky, moon) the scatter impostors (14 of their own) failed to compile. The light now uses two: the
  sun's logarithm with the altitude in its fourth component, and the sky facing up. The moonlight is looked up per pixel (one
  transmittance read, in a uniform branch skipped while it is off) and the ellipsoid's normal recomputed from the position.
  The varyings a material declares are not all known when the light is set up, so a material that cannot spare two is marked
  instead (`lightWithAtmospherePerPixel`, the impostors). Most lit pipelines seen: 12 (a night building), terrain with water 11.

Measured on SwiftShader at 640 × 400 (`gpuprof.cjs`, before and after alternated three times on a shared, loaded machine), the
scene pass did not change beyond the noise: `?example=terrain` (fixture terrain, 15:00) 590 → 546 ms on average, but the
composite pass beside it fell as much (188 → 174 ms), so the ratio stayed at 3.14; `?example=earth` 229 → 193 ms, within a
spread of 172–310 ms. SwiftShader shades as many vertices as a 640 × 400 view has a few times over pixels, and the vertex shader
now does the lookups: the saving grows with the pixels per vertex (1080p and up, real GPUs), which this machine could not
measure. The terrain's fragment shader went from 32.8 KB
and 21 texture reads to 24.3 KB and 15 (the six transmittance and irradiance reads moved to the vertex shader, 4.3 →
12.2 KB). Per pixel against per vertex in the same page, the same frame, shaders recompiled in between (fixture terrain,
`?example=terrain`): afternoon at most 1/255; sun 2° up at 60 km and 1° up at 30 km, low oblique, 99.9th percentile 1/255;
from 400 km at sunset 4/255; the globe from orbit with the terminator 3/255; no bias, only isolated pixels on edges up to
about 20/255 (37 on the orbit's imagery speckle).

### Air density profiles

`AtmosphereParameters` gives spectral quantities at three wavelengths (red, green, blue). Its defaults describe Earth,
following Bruneton's reference implementation, except that air molecules follow the International Standard Atmosphere
(as @aeronautic/core's air does). The profiles: the International Standard Atmosphere (or an exponential) for air
molecules (Rayleigh), exponential for aerosols (Mie), and a tent centred on `ozoneCenterAltitudeMeters` for ozone,
which absorbs and does not scatter. `AtmosphereParameters.fromVisibility` sets the haze from a visibility,
`AtmosphereParameters.fromAerosol` from a measured kind of haze (urban, maritime, desert...).

### Multiple scattering

`multipleScattering: 'approximated'` is Hillaire's table (2020, section 5.5), built in a small pass and folded into the
single-scattering pass, as Unreal's sky and takram's WebGPU atmosphere do. Each texel holds the light scattered more
than once arriving at a point, per unit of scattering coefficient and of sunlight, from all orders at once. The second
order is gathered over 64 directions (single scattering and the sunlit ground, each scattered isotropically), and the
higher orders follow as a geometric series, `L₂ / (1 − f)` with `f` the share of isotropic light the air around
scatters back (the same for every order, and the ground reflecting the sun but not the sky: a close approximation).

Each step along a direction takes the light scattered over its whole length, `(σs / σt)(T_start − T_end)` with the
coefficients at its middle (Hillaire's own integration), not a sample times the step: the steps are tens of kilometres
along low directions, much longer than a thick haze's height, where a sample per step counted many times the light there
is (`f` over 1 at a visibility of 10 km, and a white sky).

Measured against `'iterated'` (Bruneton's orders one by one): the first generation of the iterated sky is three to six
times slower (on a desktop GPU 8 to 9 s against 2 to 3 s at the default budget). The approximated sky's luminance is
+0.5% at noon and +0.7% at sunset on average (1.6% and 3.2% at the 95th percentile), and about a fifth brighter in deep
twilight (sun 5° below the horizon), where the sky is some fifty times dimmer. The skylight on the ground is slightly
bluer: its blue +5 to 7% by day (luminance +1 to 4%), which tints distant haze by a few levels.

### Generation pacing

`AtmosphereTextures` sizes each frame's batch of passes from the measured GPU time of the previous ones, minus the
waiter's own latency (a promise or a poll). On a fast GPU a batch can finish within that latency, leaving nothing
measurable once it is subtracted. The whole wait is still an upper bound of its GPU time: using it lets batches keep
growing instead of staying at one unit per frame for hundreds of frames. That bound only ever seeds or lowers the
estimate: raising it from a tiny batch (a copy) would shrink the next batches for no reason.

### Haze optics

The optics of the air are shared with flight effects. @aeronautic/core describes haze by the day's visibility
(Koschmieder), with Ångström's spectral law, a single scattering albedo and a Henyey-Greenstein asymmetry; `air.ts`
uses the same constants, so a scene built with `AtmosphereParameters.fromVisibility` and an effect built from the same
visibility see one haze.

The kinds of haze (`fromAerosol`) follow the OPAC aerosol climatology (Hess, Koepke and Schult 1998, 80% relative
humidity): the single scattering albedo and mean scattering cosine at 550 nm as tabulated there, and the Ångström
exponent as the mean of OPAC's two bands (350 to 500 nm and 500 to 800 nm), which the model's 440 to 680 nm channels
span. The typical visibilities and the scale heights are tuned values, not OPAC's: OPAC layers its profiles (a mixing
layer, then a free troposphere), which the model's single exponential cannot follow.

### Ephemeris

A low-precision solar ephemeris, accurate to about 0.01° between 1950 and 2050:

- Sun position: Astronomical Almanac, "Low precision formulas for the Sun" (section C).
- Earth rotation: Greenwich mean sidereal time, IAU 1982 (Meeus, Astronomical Algorithms, eq. 12.4).
- Moon position: Astronomical Almanac, "Low precision formulas for the Moon" (section D), about 0.3° in longitude, 0.2°
  in latitude and 0.2 % in distance.

Nutation, polar motion and the difference between UT1, UTC and TT are ignored: each is below 0.005°.

### Star positions

`@earthkit/stars` turns a catalogue's places (ICRS, J2000.0) into the directions the sky draws, after the IERS Conventions
(2010) and SOFA, checked against ERFA in its tests:

- Proper motion: to first order, in the shader (each record holds its motion in radians a year, the uniform the years
  since the catalogue's epoch), so a new date uploads nothing. The second-order terms reach a milliarcsecond only for
  the fastest few stars over a century. The cells are binned at the catalogue's epoch, so a star stays in them while it has
  moved less than the 0.2° margin: 102 years for the Bright Star Catalogue's fastest (HR 4550, 7.06″ a year), so 1898 to
  2102; the plugin warns once past that. A sky for another century needs a catalogue at an epoch nearer it.
- Annual aberration: first order, from the Earth's velocity, the numerical derivative of the sun's orbit (Meeus ch. 25)
  turned into the GCRS. Within 0.05″ of ERFA's barycentric velocity. In the shader the view ray is aberrated backwards,
  so the catalogue's places are looked up directly.
- Celestial to terrestrial: IAU 2006 precession (Fukushima-Williams angles, frame bias included), IAU 2000B nutation (77
  terms), the CIO-based chain with s = −XY/2 and the Earth rotation angle from UT1 (`ut1MinusUtcSeconds`). Within 0.01″
  of ERFA's `c2t06a` from 1985 to 2049. TT − UTC is fixed at 69.184 s, which only moves precession and nutation.
- Left out: polar motion (under 0.5″), diurnal aberration (0.3″), parallax (under 0.8″), the sun's light deflection.
  Refraction and extinction are the atmosphere's, as for the sun.

The lookup: an equi-angular cube of 6 × 128² cells (0.7°). Each cell lists the stars within 0.2° of it, found by sampling
the 16-sided polygon round the circle of that radius about each star, so a pixel reads its own cell only: about 0.1 star on average, 9 at most for
the Bright Star Catalogue (about 23 000 records for 9 096 stars). A star is a Gaussian of 0.6 pixel's width, capped at a third of
the margin, its integral the star's light: 10^(-0.4 (V − V_sun)) of the sun's, times the eye's dark adaptation. Colour:
B − V to temperature (Ballesteros 2012), the Planckian locus (Kim et al. 2002) to linear sRGB, over the sun's.

No catalogue ships. ESA's (Hipparcos, Tycho-2, Gaia) are CC BY-NC 3.0 IGO, with commercial use on ESA's written
authorisation; the Yale Bright Star Catalogue's ReadMe states no licence, and Debian's record of the ADC's terms allows
copies with credit but not changed ones. So `earthkit-stars-catalogue` writes the file from a copy the app obtains,
`fromStars` takes the app's own, and `createRandomStarCatalogue` makes a made-up sky: counts per magnitude as the real
sky's (log10 N grows 0.5 a magnitude, 9 000 to 6.5), denser within a quarter of the sine of galactic latitude, and B − V
from two Gaussians (hot stars near 0, giants near 1.1). The playground's example carries the 93 stars to magnitude 2.5, well-known almanac values rather than a copy of a catalogue.

### The real Moon (`@earthkit/moon`)

The atmosphere's own Moon is placed to about 0.3° and is a grey Lommel-Seeliger sphere. `@earthkit/moon` sets two slots
of the night sky: `moonEphemeris` (where the Moon is, in ECEF kilometres) and `moonSurface` (its reflectance as a TSL node
of the normal, the sun and view directions and the pixel's footprint on the disk). A new surface bumps `nightSky.revision`,
which rebuilds the sky's shader in the background; the ephemeris is read on the CPU only.

- TT − UTC is fixed at 69.184 s (2017 on), and the Moon moves 0.55″ a second, so earlier dates drift: about 6″ in
  1992, 13″ in 1975, 22″ in 1950.
- Position: ERFA's `moon98` (Meeus ch. 47 with Simon et al. 1994's arguments, BSD-3), 2.9″ RMS and 18.3″ at worst against
  ELP/MPP02 from 1950 to 2100. Matches pyerfa to 0.01″ and 1 m, and Meeus' example 47.a. Its mean ecliptic of date is
  turned to the GCRS with the Fukushima-Williams angles (Rz(−γ) Rx(−φ) Rz(ψ)), then to ECEF by `@earthkit/stars`'
  celestial-to-terrestrial matrix (within 0.05″ of `c2t06a`). The night sky's parallax from the camera stays as it was.
- Orientation: the IAU WGCCRE 2015 rotation model (pole and prime meridian with the E1 to E13 terms), giving Meeus' example
  53.a's libration within 0.05°. The shader gets one matrix, ECEF to the Moon's body frame (orientation × C2Tᵀ), and
  turns the disk's normal by it to read the map.
- Surface: Lommel-Seeliger, the albedo from the app's equirectangular map, divided by the map's mean (its last mip level, not area-weighted: a few percent),
  so the full Moon keeps its geometric albedo whatever the map's exposure. The mip level comes from the pixel's footprint,
  given explicitly, because the lookup sits in a branch where derivatives are undefined. Without a map, fractal noise.
- Earthshine: the Earth as a Lambert sphere of geometric albedo 0.37 seen from the Moon at its phase, times
  (R_Earth / distance)²: about 1e-4 of sunlight at new Moon, 0 at full. Computed on the CPU each frame from the sun's direction.

No map ships: NASA's CGI Moon Kit (LRO camera mosaic) states no licence on its page.

### Airglow

`NightSky.getAirglowRadiance` is the zenith brightness times the length of the ray inside the emitting shell over the
shell's thickness, so it brightens towards the horizon (the van Rhijn effect) and, seen from above the layer, glows as a
thin band along the limb; the part of the shell behind the planet is left out. From under the layer it is dimmed as
Krisciunas & Schaefer (1991) model it, `10^(-0.4 k (X - 1))` with X the van Rhijn factor (the scattered airglow fills in
what the air takes, so the horizon stays about three times the zenith); from above, by the air along the ray
(`transmittance`). It fades out where the ray's lowest point is sunlit (sun above 12° below the horizon there), as the
day's sky swamps it. It is not drawn over geometry, where it would add about six zeniths' worth along the night side's
limb.

### Sun shadow map

`SunShadowMap` looks along the sun: each texel is one sun ray, and holds the light that reaches the ground through every
registered shadow along it (`SunShadowDefinition.transmittance`, evaluated under the ground on that ray, below every
caster). Any point of the ray below the casters is shadowed alike, so terrain, sea, buildings and models share it; points
above every caster's `topAltitudeMeters` are in the sun. Two cascades side by side: a near one, three times the camera's
altitude across (8 km at least, in powers of two), and a far one sixteen times wider or to the camera's horizon (the
whole globe from orbit). Beyond, no shadow. A shadow registered or removed changes no shader but the map's own pass,
compiled in the background while the map keeps its last content.

It is drawn again when what it holds changed (`DrawnValues`): a shadow's `revision` (the clouds': 2 m of drift, a
setting, the fade to the flat map), the sun by 1e-4 rad (held until then, so the snapped centres stand still), camera
movement of a sixteenth of a cascade's half width (`RECENTRE_SHARE`: the readers use the placement drawn, so the camera only
sits a little off centre), or their extents; 30 frames after the last draw at the latest. A shadow without a `revision` is
drawn every frame. With a 10 m/s wind that is about 5 draws a second instead of 60. Following each texel instead (31 m in
the near cascade at the least) drew it on most frames of a pan; on SwiftShader, at 60 simulated frames a second, panning
at 55 m a frame, 0.19 draws a frame became 0.04, and each draw cost half a frame there.

### Object shadows

`ObjectShadowMap` holds what models (`castShadow`) and the style's buildings cast: up to three layers of one depth array
texture, orthographic along the sun. Not three's `castShadow` on the light: its `ShadowNode` multiplies the light's
colour, which here carries the sky's light too, it has one map, and turning it on rebuilds every lit shader. The
reads are in every lit shader behind a uniform branch, for one more texture (13 of 16 for the sea, the most of any).

- **Where**: the cascades start at the nearest caster, not at the camera, so a city seen from 2 km up gets the finest one.
  Each covers the sphere around its part of the view, 1.2 times over, and stays until the view leaves it. Its centre
  lies on whole texels.
- **When**: from the light node's `updateBefore`, inside the scene's render, as three's: matrices are this frame's then, and
  an app's models may move after `earth.update`. A cascade is drawn when it no longer covers the view, or what it holds
  changed: where its casters stand (to about a quarter of its texel), their geometry, materials and versions (`DrawnValues`, without its half-second refresh), or the
  sun by 1e-4 rad. For a change only, the nearest goes at once and the others one a frame, and the earth is asked for the
  next one. A mesh that may be animated is drawn in every frame, but asks for none.
- **Precision**: the shaders get `cascade ← view` matrices multiplied in 64 bits on the CPU and applied to `positionView`.
- **Edges**: casters draw both faces. three's default, the faces turned from the sun, leaked light along the foot of every
  wall. The point is moved off its surface by 1.5 texels and towards the sun by 0.75 instead.
- **Buildings** move their vertices in the shader, so their tiles give their own bounds and count their changes
  (`setShadowCasterBounds`). Other meshes with a position node are drawn again every frame.

### Sky layer map

`SkyLayerMap` is a hemi-octahedral map of the upper hemisphere in the frame of the ground point (up its vertical),
without a seam. Each texel holds the layers' premultiplied light (rgb) and transmittance (a) along its direction, from
that point. A reflection elsewhere reads it where its mirror ray meets the lowest layer's height
(`SkyLayerDefinition.altitudeMeters`), seen from the ground point, so the clouds mirror where they stand; without a
height, along its own direction. Rays that look below the point's horizon read the horizon. A layer registered or
removed changes no shader but the map's own pass, compiled in the background while the map keeps its last content. It is
drawn again like the sun shadow map: a layer's `revision`, the sun, the ground point by 0.5 % of the layer's height, or
the light and the air (`AtmosphereContext.followLight`); and only in a frame that draws a reader. Each read
(`SkyLayerMap.radiance`) is a node that, before the frame's first object drawn with it, draws the map if `update` found it
stale, from within the render as the object shadows are; a material whose roughness is a number at or above the mirror's
range (`mayReflectSky`) does not count, as its shader skips the read. Drawn on every frame of a pan before (the ground
point moves by more than 50 m), it was 18 % of the GPU time of a cloudy view with nothing glossy on SwiftShader.

## Atmosphere and @aeronautic effects

@aeronautic's effects (afterburner today; contrails and wing vapour later) render inside the atmosphere with one
sun, one air and one haze. Playground: `/?test=afterburner&fixtures`.

- **Pipeline.** `<Atmosphere renderPipeline={false}>` leaves the render pipeline to its children (`useAtmosphere()`).
  `atmosphere.createBackdropNode(camera)` is the `backdropNode` of @aeronautic/core's `volume_pass`: the opaque
  scene gets aerial perspective and the sky, and the plumes are composited over it at half resolution.
- **Haze on effects.** `atmosphere.createAerialPerspectiveAlongRay()` gives transmittance and in-scattered light
  for any distance (and optionally direction) in a shader; the playground's afterburner `radiance` hook applies
  it premultiplied.
- **Light.** `atmosphere.getSunAndSkyIlluminance(ecef)` (CPU) and `getSunAndSkyIlluminanceNode(ecefKm)` (TSL)
  give sunlight and skylight anywhere. They agree to 0.02 % in the browser check. The bridge
  (`apps/playground/src/aeronautic/atmosphereBridge.ts`) converts them to @aeronautic's units: its radiance unit
  is a 2000 K blackbody's luminance, 4.65 × 10⁵ cd/m².
- **Air.** Air molecules now follow the International Standard Atmosphere by default (as @aeronautic's
  `standard_atmosphere`), with `temperatureOffsetKelvin`. `AtmosphereParameters.fromVisibility(m)` sets the
  haze the way @aeronautic's `extinction()` does, and `parameters.getAirExtinction(altitude)` hands effects the
  sky's own air in @aeronautic's `Extinction` shape. This changes every sky slightly: the Rayleigh column goes
  from 8.0 to 8.43 km of sea-level air. `rayleighDensityProfile: 'exponential'` restores Bruneton's profile.
- **Bridge rules.** An effect that takes the air's extinction (@aeronautic's `Extinction`) gets
  `atmosphere.parameters.getAirExtinction(altitudeMeters)`, not `extinction(visibility, …)`: the sky's haze thins
  with altitude, @aeronautic's visibility-based haze does not. One-point CPU lighting suits a nozzle; an effect
  kilometres long (a contrail) reads `atmosphere.getSunAndSkyIlluminanceNode` per sample, with the same unit
  conversion. The plume's exposure is the scene's (tone mapping applies to both alike), so a flame is as bright
  against the sky as in nature.
- **three 0.187.** @aeronautic 0.x pins three 0.186.x. A pnpm `peerDependencyRules` entry lets the playground
  run it on 0.187, and it works in the browser check. The proper fix is an @aeronautic release for 0.187.

![afterburner over terrain](afterburner-on.png)

## W13, part 1: right-to-left text (Arabic, Hebrew)

Arabic and Hebrew labels read in the right order and Arabic letters join, in the worker, with no dependency.

- **Deviation from the brief.** The brief offered two paths: the app passes MapLibre's `@mapbox/mapbox-gl-rtl-text`
  (ICU in wasm) through a `textShaping` option, or a built-in bidi and Arabic joining tables. We took the second.
  The plugin is ICU compiled to wasm, which the app must host and the worker must load before any right-to-left label
  can lay out (MapLibre re-lays every tile when it arrives); functions cannot cross into our worker, so it would
  need a URL and a loading state. `@pmndrs/glyph` was also ruled out: it shapes with HarfBuzz in wasm (MBs) and
  draws its own glyphs, while MapLibre styles bring PBF glyphs. The built-in path is two files of compact
  tables, synchronous, and does what the plugin does for map labels.
- **Arabic** (`worker/arabic.ts`): Unicode joining types for U+0620–U+06FF and U+0750–U+077F, harakat transparent
  to joining, lam-alef ligatures, out to presentation forms (U+FB50–U+FEFF). Letters with no presentation form
  (some Kurdish and Pashto ones) keep their own glyph while their neighbours join to them, as ICU does. Labels with
  Arabic take no `text-letter-spacing` (MapLibre's rule), which would open gaps in joined words. Shaping runs on
  the whole `text-field` across its `format` sections, before glyphs load, so the glyph server's presentation-form
  ranges are what is fetched, as with the MapLibre plugin.
- **Bidi** (`worker/bidi.ts`): UAX #9 rules P2–P3, W1–W7, N1–N2, I1–I2, L1–L2 and L4 (mirrored brackets), from a
  compact table of bidi classes (anything unlisted is L). Levels resolve per paragraph (explicit newlines); lines
  wrap in logical order and each line is then reordered, as ICU's `ubidi_setLine`. Labels without a right-to-left
  character skip it. Left out: explicit embeddings and isolates (stripped to BN) and bracket pairs (N0).
- Labels keep their style text (reading order, unshaped) as their identity: `getScreenLabels` reports it.
- **Browser check** (`run.mjs scripts`, `?map=scripts`): four names (Arabic with a lam-alef, Hebrew, Arabic with
  digits, Latin with bracketed Hebrew) show and draw text, on WebGPU and WebGL 2. Screenshots `map-scripts-*.png`.
- Unit tests: `test/scripts.test.ts` (joining forms, ligatures, marks, sections; classes; Hebrew with digits, Latin
  inside right-to-left and the reverse, Arabic numbers and decimals; glyph order, mirroring, wrapping and letter
  spacing in `shapeText`).

## W13, part 2: complex scripts (Indic, Thai)

- **Clusters drawn whole** (`worker/clusters.ts`). Devanagari and the other Indic scripts, Thai, Lao, Tibetan,
  Myanmar, Khmer and Tai Tham are split into grapheme clusters with `Intl.Segmenter` (which keeps Indic conjuncts
  together, GB9c). Each cluster stands in the text as one plane-15 private-use code point, so glyph loading, the
  atlas, bidi and line breaking need no change; the glyph provider draws the cluster string with TinySDF on the
  local font, where the browser's canvas shapes it (MapLibre's local-ideograph path, extended to clusters). Clusters
  never go to the glyph server, which cannot shape. A cluster can be taller than the 24 px em box TinySDF sizes its
  canvas for, so clusters use a renderer built for 48 px drawing at 24 px (it sets TinySDF's untyped `ctx.font`;
  re-check when bumping `@mapbox/tiny-sdf`).
- **Word breaks.** Thai, Lao, Khmer, Myanmar and Tai Tham get a zero-width space between the words
  `Intl.Segmenter` finds, a break opportunity for `text-max-width`.
- No letter spacing on these labels (it would cut the Devanagari headstroke between clusters).
- Limits: shaping is per cluster, so the rare ligatures across clusters are not formed, and clusters are found per
  `format` section. The code point registry lives for the worker (65,534 clusters, then text falls back to code
  points). Each cluster takes an atlas slot per font stack and the glyph atlas never evicts, as for CJK: panning
  across many South Asian cities in several weights can fill it (new glyphs are then skipped with a warning).
  Grouping a conjunct like ल्ली into one cluster needs Unicode 15.1 segmentation (ICU 74: current Chrome, Node 22);
  older engines split it and draw a visible virama. A worker with no OffscreenCanvas keeps the code points and
  draws the glyph server's unshaped letters, as before.
- `@mapbox/tiny-sdf` is now pinned (2.3.0) and listed in AGENTS.md with the other private-API overrides.
- Browser check: `?map=scripts` adds नई दिल्ली and ถนนสุขุมวิท. Unit tests: clusters, reuse, Thai word breaks,
  `shapeText` with clusters.

## W13, part 3: vertical text (`text-writing-mode`)

- `shapeText` with `vertical` (point labels whose `text-writing-mode` lists `vertical` first, and that hold a CJK
  character and no right-to-left text) lays lines out as columns, right to left. Upright characters (UAX #50
  U / Tu, simplified to the CJK, Hangul and fullwidth blocks) advance one em and sit centred on the column;
  punctuation swaps to its vertical form (U+FE10–U+FE48) when the font has the glyph; runs of other characters
  are laid out as horizontal text and turned 90° clockwise. A turned glyph is a `ShapedGlyph` with `rotated`,
  whose quad `layoutPointLabel` turns, so screen labels, collisions and draped labels need no other change.
- Limits: lines break only at spaces, so a long CJK name stays one tall column where MapLibre breaks between
  ideographs; turned Latin runs sit on the horizontal line box, a few pixels off the column centre (MapLibre adds
  a fixed correction); UAX #50 orientation is simplified to block ranges with a short list of turned exceptions.
- Deviation from MapLibre: only the first writing mode is used (MapLibre places the next mode when the first
  collides, which would mean shipping two layouts to the main thread). Line labels stay horizontal.
- Browser check: `?map=scripts` adds two vertical Japanese names (one with a Latin letter); they must stand more
  than twice as tall as wide. Unit tests: upright stacking, turned Latin runs, columns, vertical forms, horizontal
  fallback, turned quads.

## W14: image and video sources

`ImageSource` and `VideoSource` (`<ImageSource url coordinates>`, `<VideoSource urls coordinates>` inside
`<Imagery>`) drape a picture or a video over four `[longitudeDegrees, latitudeDegrees]` corners, MapLibre's
`image` and `video` sources.

- **One path for both.** `GeoreferencedImageOverlay` extends `DrapedLayerOverlay`: it reuses the region cache,
  the compositor's per-frame budget and the redraw-in-place of plugins' draped layers, and takes a layer slot
  like any imagery overlay (`ImageOverlayPlugin` orders it with the imagery, not above it). Each region draws one
  quad. The corners go through Heckbert's `squareToQuad` into the region's own space, computed in 64-bit on the
  CPU, and the fragment shader applies the inverse homography per pixel, so the picture is exact in Web
  Mercator at every zoom and edge. A picture across the antimeridian is unwrapped from its first corner.
- **Deviation from the brief for video.** The brief suggested sampling a `VideoTexture` live in the terrain material
  to avoid recomposition. That needs a material hook plus a texture slot and per-vertex projective UVs that the
  overlay pipeline does not have. Instead each decoded frame invalidates the regions the video covers (nothing
  while paused), and a frame is skipped while the previous one is still being drawn. The cost is one quad per
  covered region per frame; a video covering the whole screen at 30 fps would redraw every visible region 30
  times a second, which a live material sample would avoid. Measured on SwiftShader only (it follows the
  compositor at a few frames per second there); a real GPU is the thing to measure if full-screen video matters.
- **Browser check** (`run.mjs georef`): a four-colour picture on a skewed quad lands in its corners and ends at
  its edge (WebGPU and WebGL 2), and the video colour changes over time.
- Not supported yet: `image` and `video` entries inside a `MapStyleSource` style, `canvas` sources, video
  controls beyond `play()` / `pause()` and the element.

## W16: style root properties

The earth follows a map style's root `terrain`, `center`, `zoom`, `bearing`, `pitch` and `projection` when the app
does not set them. `readStyleRoot` (`src/vector/styleRoot.ts`) maps them; `Earth` follows the map style sources of its
imagery layers (`styledata`), and `MapStyleSource.getStyleRoot()` returns the reading.

- **Terrain.** With no terrain from the app, the earth builds one from the root `terrain`: a `RasterDemSource` of
  the raster-dem source it names (`tiles` or TileJSON `url` resolved against the style URL, `encoding`, factors,
  `maxzoom`, `attribution`) with its `exaggeration`. `setTerrain(app)` drops and disposes it; `setTerrain(null)`
  brings it back. A new exaggeration (`setStyle`) applies in place; a new source rebuilds it. In React this means an
  empty `<Terrain />`. Since nothing loads a style while there is no terrain to drape it on, the earth loads it
  itself to read the root (with the page's `fetch`, not 3DTilesRenderer's queue the overlay uses: one small JSON).
  The DEM source cannot use the style's protocols or `pmtiles://` (`RasterDemSource` has none): such a source, or
  one without `{z}/{x}/{y}` tiles, warns stating the fix and is skipped. With `requestHeaders` or `transformRequest`
  set, the terrain still loads, without them, and a warning says so.
- **Starting view.** `center`, `zoom`, `bearing` (`headingDegrees`) and `pitch` (`pitchDegrees = pitch - 90`) apply
  once, from the first style that has them, as MapLibre does while its transform is unmodified: not when the app
  gave `initialView`, and not when the camera was placed before the style loaded: by `jumpTo` or an animation, or
  moved out of the Earth's centre, where a fresh three.js camera starts (`setCameraView`, controls, app code). The centre lands on the ellipsoid because the terrain has
  not loaded yet: the browser check, pitched 70° from straight down over a 5.8 km hill, starts 0.02° short.
- **Projection.** `'mercator'` → `'2d'`; `'globe'`, `'vertical-perspective'` and expressions (MapLibre's globe preset
  is one that flattens from zoom 10 to 12) → `'3d'`, unless the app gave `view` (`<Earth view>` no longer defaults to
  `'3d'` in React; `setView` also takes over). The first style's projection applies at once, a later change morphs.
- **Not read: `light`, `sky`, `fog`.** The Bruneton atmosphere lights and hazes the scene from the sun's real
  position (`date`); a style's light direction or sky colours would contradict it, and the flat map is unlit.
  Mapping `fog` ranges onto aerial perspective is possible but would fake a physical quantity; left out.
- **Root changes through `setStyle`.** MapLibre's diff expresses root changes as `setTerrain`, `setCenter`… commands
  the renderer skips; `MapStyle` now copies the root properties into its document on the diff path, so `getStyle()`
  and the earth see them.
- **Browser check** (`run.mjs style-root`, `?terrain=style`): an empty `<Terrain>` and a style with the DEM fixture
  as root terrain (exaggeration 1.5) and a center, zoom, bearing and pitch: the terrain is built from the style,
  heights read 1.5 times the fixture's (within 0.5 m), the camera starts at the style's view, and the style's
  raster layer drapes on it.

## Round 3: faster atmosphere startup

Lookup-texture generation was the slowest part of startup and caused long frames while it ran. Three changes:

- **One single-scattering pass instead of three.** Rayleigh and Mie single scattering are integrated once and
  written to two textures by a multiple-render-target pass, then copied texel for texel into the scattering
  texture. The generated textures are bit-identical to before on WebGPU and on the WebGL 2 fallback.
- **Batches timed on the GPU.** Each animation frame runs a batch of passes (or slices of 3D passes) sized so
  that it takes about `generationBudgetMillisecondsPerFrame` (default 4 ms) of GPU time. The cost is measured
  after each batch (WebGPU `onSubmittedWorkDone`, a WebGL 2 fence), after the app has submitted its own
  frame, so the same code adapts to a desktop GPU and a phone. Batches grow at most twice as heavy as the
  last measured one, a shader's first compile is not counted, cheap copy passes run all slices at once, and
  a GPU that stops answering falls back to a fixed number of passes per frame. `Infinity` generates
  everything in one frame (a loading screen).
- **IndexedDB cache.** Generated textures are stored keyed by every parameter, the storage type and
  `ATMOSPHERE_PRECOMPUTE_VERSION` (a unit test fails when the generating code changes, as a reminder to bump
  it). Later page loads copy them back instead of generating. On by default (`<Atmosphere cache={false} />`
  opts out); two sets are kept, 8 MB each. A read-back that
  cannot be right (a WebGL 2 driver that cannot read half floats leaves zeros) is never stored. The
  playground caches in dev too (`?nocache` turns it off).

`earth.inspect().atmosphere` now also reports `generationFrames` and `loadedFromCache`, and the playground
shows them in the bottom-left corner. Playground switches: `?nocache`, `?atmosphereBudget=<ms>`.

### Results in SwiftShader (CPU rasteriser: compare the two columns, not the absolute numbers)

Textures alone (`tests/atmosphere.mjs`), output bit-identical before and after on both backends, from
generation and from the cache:

| Run | Before | After |
| --- | --- | --- |
| WebGPU, total generation | 30.2 s | 18.7 s |
| WebGPU, longest frame during generation | 2033 ms (p95 633 ms) | 16.8 ms (p95 16.8 ms) |
| WebGL 2, total generation | 51.2 s | 42.4 s |
| WebGL 2, longest frame during generation | 1400 ms | 83 ms (p95 16.7 ms) |
| Second page load (cache hit) | same as first | 0.20 s WebGPU, 0.15 s WebGL 2, about 10 frames |

Inside the full map scene, SwiftShader frames take over a second each, so paced generation runs one pass per
frame and takes minutes (237 frames); the browser checks pass `?atmosphereBudget=Infinity`. A pass is never
split, so on a real device generation needs at least about 240 frames (4 s at 60 fps) the first time. If a
phone shows long frames or a slow first start, the next steps are splitting density slices into row bands
and a larger budget when the app has headroom.

`node apps/playground/tests/atmosphere.mjs [webgl] [cache]` (with `pnpm dev` running, under xvfb) prints these
numbers and fingerprints of the textures.

Transmittance in thick haze: `AtmosphereModel.getTransmittance` divides two lookups of the transmittance to the top of the
atmosphere. Near level at 4 km of visibility that optical depth passes 87, the 32-bit texel is 0 and the haze over 20 m
came out black (blue lost first). Where the divisor is under 1e-6 the segment is now integrated in eight steps: on a CPU port of
the lookup over 5000 rays, the mean error went from 5e-2 to 2e-3 at 4 km and from 1.4e-3 to 5e-4 at 40 km. A higher limit
is closer still, but more pixels integrate. The default air's textures changed by under 0.04 %, so its version stayed.

Where the generation time goes (WebGPU on SwiftShader, each unit timed alone, defaults): the scattering density of each
order about 4.2 s (8 zenith samples), the multiple scattering of each order about 1.7 s, single scattering 1.8 s, and
everything else (transmittance, irradiance, copies) under 0.5 s together. Shader compilation is not a factor: generating
twice in one page saves only 0.5 s. `higherOrderScatteringDensityAngularSamples` trims the density of orders 3 and 4
(6: 13% faster overall, scattering 0.4% off on average and 2.5% at most; 4: 18% faster, 1.1% and 6.9%), left unset
(following `scatteringDensityAngularSamples`) by default. On SwiftShader the multiple and single scattering passes cost 1.6 and 2.6 times what `PASS_COST` estimates
relative to the density (its 3D lookups are filtered by hand there); the pacer measures milliseconds per weight, so this
only skews the batch sizes, and GPU numbers should decide any change.

`AtmosphereParameters.multipleScattering: 'approximated'` (opt-in) skips the iterated orders, which are about 90% of that
time: Hillaire's 2020 multiple-scattering table (32 × 32 texels, 64 directions × 21 steps each) is built first, and the
single-scattering pass adds `∫ T σs Ψms` along each ray to Rayleigh's texture (divided by its phase function, as the
orders are stored), then one indirect-irradiance pass reads the result. WebGPU on SwiftShader: 21.3 s and 237 frames
down to 3.6 s and 39 frames. Against the iterated sky in the map scene: luminance +0.5% at noon (1.6% at the 95th
percentile), +0.7% at sunset (3.2%), +23% with the sun 5° below the horizon (a sky about 50 times dimmer). The default
`'iterated'` textures are bit-identical to before.

Later measured on a desktop GPU (NVIDIA Ampere, Chrome 153, `?globe&nocache`, default 4 ms budget): iterated 8.5 to 10.3 s and
about 226 paced frames, approximated 3.1 to 3.2 s and 37 frames. `'approximated'` became the default then; `'iterated'`
stays one setting away.

### On devices

The playground is published to GitHub Pages by `.github/workflows/playground-pages.yml` once Pages is enabled
(Settings → Pages → Source: GitHub Actions). Open it once to warm the cache, then with `?nocache` to time
generation; the bottom-left line gives the time and frame count.

| Device | Browser | Generation | Frames | Cache load |
| --- | --- | --- | --- | --- |
| Pixel | Chrome | to measure | | |
| iPhone | Safari | to measure | | |

### Baking atmosphere.bin.gz

`@earthkit/baked-atmosphere` ships the default parameters' lookup textures, generated in the playground and exported with
`atmosphere.exportTextures()` (which gzips them). Bake again when that package's `pnpm test` says the file is stale (the
precomputation changed): start the playground (`pnpm dev` at the root), then run `node packages/baked-atmosphere/scripts/bake.mjs`
(under `xvfb-run -a` without a display). Prefer `BROWSER_CHECKS_GPU=1` on a machine with a GPU: every visitor downloads this
file, and SwiftShader, the CPU rasteriser used otherwise, is only close to a GPU's results.

## Round 2: our own atmosphere, GPU imagery, takram removed

Romain's call after round 1: drop takram and write our own atmosphere, and move imagery composition to the GPU.
Both are done, reviewed by a second model and fixed. The library now depends only on three, 3d-tiles-renderer
and (optionally) React and R3F, and it makes no network request of its own.

### Atmosphere (`src/atmosphere/`)

- Bruneton 2017 precomputed scattering, ported to typed TSL (BSD-3, see THIRD_PARTY_NOTICES.md).
- Lookup textures are generated on the device at startup from `AtmosphereParameters` (SI units), with fragment
  passes only, so WebGPU and the WebGL2 fallback behave the same. Change the parameters (haze, another planet)
  and the textures regenerate. Generation is spread over about 60 frames to avoid a hitch; until it finishes the
  scene renders without haze or sky, and `earth.inspect().atmosphere.ready` turns true when it does.
- Transmittance and irradiance are always 32-bit (half floats flush grazing-ray transmittance to zero and give
  NaNs near the horizon on phones). Scattering is half float everywhere: the sky it
  draws is the 32-bit one within a display step. Memory: 8 MB kept, plus 24 MB transient during generation.
- Positions are corrected per fragment so the model's altitude equals the height above WGS84 (view and sun
  directions are rotated to match, so the sky horizon meets the terrain within 0.01°): exact on the
  ground at every latitude, within 27 m above ground even from 20,000 km.
- Sun light is a `DirectionalLight` registered with `Light.registerNode` (r187's replacement for `addLight`):
  sunlight attenuated at each fragment plus sky irradiance as ambient. Stock `MeshStandardNodeMaterial` works.
- Our own solar ephemeris (Astronomical Almanac + GMST), unit-tested against solstice and equinox values.
- The playground creates the renderer with `reversedDepthBuffer: true`; without it, haze bands from orbit
  (float depth steps reach hundreds of km). The atmosphere warns once if it is off.
- Not done: stars, moon, shadow length, and correction for geometry beyond the horizon.

Generation time is not measured on a real GPU yet: SwiftShader (a CPU rasteriser) takes 40 to 55 s, which says
nothing about phones. Measuring it on a Pixel and an iPhone is the first on-device task.

### Imagery (`src/tiles/imagery/`)

- Each terrain tile's imagery is composed on the GPU into a 256×256 render target, one quad per covering source
  tile, instead of a main-thread canvas. Decoding was already off-thread (`createImageBitmap`).
- On SwiftShader the main-thread cost per tile went from about 58 ms (canvas upload) to about 1 to 2 ms.
- Compositions run inside a per-frame budget (2 ms by default, `imageryCompositionBudgetMilliseconds`). Tiles
  3DTilesRenderer is waiting for go before preloads. Source tiles' GPU copies are freed once composed. Frames
  are requested while work is pending, so R3F's `frameloop="demand"` works.
- `earth.inspect().terrain` reports `imageryTilesComposited`, `imageryMainThreadMilliseconds` (last frame) and
  totals, for on-device profiling.
- It overrides a private 3d-tiles-renderer class instance (`TiledRegionImageSource`), isolated in
  `composeRegionsOnGpu.ts`: pin the version, and ask upstream for an extension point.

Why render-to-texture (`ImageryCompositor`), and not sampling the source tiles in the terrain shader:

- The terrain fragment shader keeps one texture sample per imagery layer. Sampling the source tiles directly would need
  a loop over every covering source tile, per-tile UV rectangles in uniforms, and a texture array or atlas with its own
  slot allocator. That costs fragment time on every frame (phones are fill-rate bound) and many mobile GPUs only expose
  16 samplers per stage.
- Composition happens once per terrain tile and layer: a 256 × 256 pass with one quad per covering source tile (usually
  1 to 4). The GPU cost is negligible; the main-thread cost is one `renderer.render` call.
- It is a plain raster pass, so it runs the same on WebGPU and on the WebGL2 fallback.
- No reprojection is needed per pixel: 3DTilesRenderer computes each terrain vertex's layer UV in the overlay's
  normalised projected space (Web Mercator for EPSG:3857), so in that space the composite is an axis-aligned blit.
  Placement is identical to the CPU canvas it replaces.
- Source-tile GPU memory: a source tile's GPU copy is only needed while a queued composition (or a terrain tile that
  shows that source tile as is) uses it. The compositor reference-counts those uses and disposes the GPU copy when the
  count reaches zero, so source tiles do not sit uncounted next to the LRU-counted composites. `Texture.dispose()` frees
  only the GPU copy: the decoded ImageBitmap stays with the image source (three never closes it), and a later use
  uploads it again.
- Orientation: three r187 samples ImageBitmap textures (decoded with `imageOrientation: 'flipY'`) and render targets
  with v = 0 at the top of the image on both backends. Quads are drawn with north up, so the composite keeps that
  convention, the same as a single source tile; the terrain shader flips v for both.
- Queues keep latency low: 3DTilesRenderer locks (and so queues) a terrain tile's imagery as soon as the tile starts
  downloading, in network order, but only waits for it later, in its own priority order. `prioritize` moves a
  composition that is being waited for ahead of the ones that are only preloads. Recompositions (content that changed
  under a texture already shown) go between the two: a stale texture is better than a hole, and a preload that becomes
  visible is prioritised then.
- Lifetime in `composeRegionsOnGpu`: the region cache (upstream `DataCache`) aborts an entry's signal whenever it drops
  the entry, before calling `disposeItem`, whether the entry is queued, has just resolved, or is stored. So the abort
  listener is the one place that frees what an entry holds. Removing it on success would leak the target when the entry
  is dropped between the promise resolving and the cache storing the result (the cache then calls `disposeItem(null)`).
  `disposeItem` only unlocks the source tiles.

### Results now

| Check | Result |
| --- | --- |
| Precision, highPrecision on | 1 cm = 128.7 px, worst error 0.7 px |
| Map, atmosphere off | imagery drapes correctly (78 % checker pixels), same image as the canvas path |
| Map, atmosphere on | sky, horizon glow, haze, sunlit terrain (92 % sky or haze, 0 % black) |
| WebGL2 fallback | same images |
| Console and Vite startup | no warnings or errors |
| Unit tests | 66 pass |

![map with atmosphere](map-atmosphere-on.png) ![from orbit](map-orbit.png)

---

## Round 1 (historical)

**Question:** can we build earthkit on 3DTilesRendererJS and takram three-geospatial, rendering
with WebGPU through React Three Fiber v10? And do we keep centimeter precision at planet scale?

**Answer:** yes, with two caveats.

1. takram needs patching to run on three r185 and later.
2. Imagery composition runs on the CPU, which is a performance concern for mobile.

Both are fixable, and neither changes the architecture in the proposal.

Versions tested:

- three 0.187.0
- @react-three/fiber 10.0.0-alpha.6 and @react-three/tsl 10.0.0-alpha.6
- 3d-tiles-renderer 0.5.4
- @takram/three-atmosphere 0.19.1 and @takram/three-geospatial 0.9.1
- React 19.3

## What runs

```tsx
<Canvas>
  <Earth date={new Date('2026-11-22T07:00:00Z')}>
    <Terrain>
      <QuantizedMeshSource url="https://terrain.reearth.land/cesium-mesh/ellipsoid/" />
    </Terrain>
    <Imagery>
      <RasterTileSource url="https://tile.openstreetmap.org/{z}/{x}/{y}.png" />
    </Imagery>
    <Atmosphere />
    <EarthControls />
  </Earth>
</Canvas>
```

Every component has a vanilla class of the same name (`new Earth()`, `new Terrain({ sources })`…). The React
layer only wires them to the R3F scheduler and the render pipeline. `earth.inspect()` returns plain JSON
(tiles loaded, visible, downloading, memory used and budget) for agents and tests.

## Results

All checks ran on real WebGPU, on Chromium with the SwiftShader Vulkan adapter. That adapter is a CPU
rasteriser, so these results show **correctness only**. Frame times here say nothing about phones.

### Precision: 1 cm at the summit of Fuji

The test places two 2 mm cubes 1 cm apart at 3776 m on the WGS84 ellipsoid and views them from 5 cm.
It then nudges them six times by 0.5 mm and finds their centroids on screen.

| `renderer.highPrecision` | Separation for 1 cm | Worst centroid error over 0.5 mm nudges |
| --- | --- | --- |
| on | 128.7 px (0.08 mm per px) | 0.94 px (0.07 mm) |
| off | cubes collapse into one | red cube not found |

three's `highPrecision` (model-view matrices computed in 64-bit on the CPU, relative to the eye) is enough.
We do not need our own relative-to-center rebasing. `Earth` turns it on when it connects to a renderer.

![precision on](precision-on.png) ![precision off](precision-off.png)

### Map: quantized-mesh terrain, raster imagery, atmosphere

The map check uses synthetic tiles served by the playground: a quantized-mesh encoder and a PNG checker
pattern. The sandbox cannot reach any tile host, so this check never touches the network.

| Atmosphere | Tiles loaded | Tiles visible | Result |
| --- | --- | --- | --- |
| off (plain lights) | 106 | 41 | the imagery drapes on terrain (79 % of pixels show the checker) |
| on | 106 | 41 | sky, sun light and aerial perspective render (89 % of pixels are sky-blue or hazed) |

![map with atmosphere](map-atmosphere-on.png)

The screenshot shows Fuji's area from 60 km at 16:00 local time on 22 November, with the sun low in the
south-west. The pink horizon band and the heavy haze over the dark synthetic albedo match what the
Bruneton model gives at that sun angle.

## What it took

### takram on three r185+ (patched)

- three r185 changed `struct()` to return a proxy. takram's `FnLayout` and `AtmosphereContextNode` read
  `struct.layout.name`, which no longer exists, so every atmosphere node fails to build.
- `patches/` fixes both packages: about six lines through `pnpm patchedDependencies`.
- The patches also fix a third bug: takram's blue-noise texture node dropped a custom `url` when TSL
  cloned it, so the texture always came from GitHub.
- **Maintenance risk:** the last takram release was May 2026. If an upstream PR does not land, vendor the
  atmosphere (MIT, a few thousand lines of TSL) under `src/vendor/`. We would then own it, which we will want
  anyway for mobile tuning.

### Runtime assets

- takram fetches its blue-noise texture (`stbn.bin`) from GitHub LFS at runtime. `stars.bin` ships in npm.
- `<Atmosphere starsUrl blueNoiseUrl>` lets an app self-host both files. We should ship them as package
  assets and default to those, so a fresh install needs no third-party host.

### Two integration traps

Both are fixed in `Atmosphere`, but they show where users would get stuck without the library:

- The sky compiles against `context.camera`. Inside a post-processing pass, the renderer's camera is the
  full-screen quad's, so sky rays point into the ground. `createAerialPerspective` now takes the scene camera.
- The aerial-perspective node keeps the scene's cleared alpha (0) in sky pixels. On a transparent canvas,
  the sky became the page behind it. The output is now forced opaque.

### 3DTilesRenderer

- **Works:**
  - quantized-mesh terrain
  - XYZ overlays
  - GlobeControls, which fits near and far for us
  - the LRU memory budget
- **Overlay material:** the stock `ImageOverlayPlugin` builds a GLSL `onBeforeCompile` material. We swap it
  for a TSL one by overriding its `_wrapMaterials`, which is a private API. We should pin the version and
  upstream a hook.
- **CPU composition:** overlays compose tiles on a main-thread canvas (`TiledTextureComposer`). On a phone,
  that is the most likely source of frame drops while panning. The fix that matches the "bake on the GPU"
  goal is a render-to-texture compositor (one draw per source tile), or a texture array sampled in the
  terrain shader. This should be the first performance task.
- The package declares an R3F peer of `^8 || ^9`. It is silenced in `pnpm-workspace.yaml`. Its R3F entry
  is not used.

### R3F v10

- `<Canvas>` is WebGPU by default. The scheduler's ids and `before` / `after` give a clean order:
  `earth:controls` runs before `earth:update`, which runs before render.
- `useRenderPipeline` from `@react-three/tsl` is the right hook for the atmosphere pass.
- `@react-three/fiber/extension` (the library entry) has no JSX types for `<primitive>`, so `<Earth>` adds
  its group with `scene.add`.

### Testing WebGPU in CI

Headless Chromium drops the GPU instance as soon as it presents a WebGPU canvas. What works is a headed
Chromium under `xvfb-run`, with SwiftShader's Vulkan backend:

```sh
pnpm dev &
xvfb-run -a node apps/playground/tests/run.mjs   # precision + map, writes test-results/
```

The flags are in `tests/run.mjs`. It should run on stock Linux CI runners, though only this sandbox has been tried.

## Not done in the spike

- Measuring frame time on a real Pixel and iPhone. This is the next step, with a hosted playground build.
- The 2D view and the morph to it, the columbus mode, and vector tiles (MapLibre style, PMTiles). They are
  designed in the proposal but not spiked.
- Strict types on the three adapted TSL files (`// @ts-nocheck` for now).
- Real tiles: the sandbox has no route to tile hosts, so the playground defaults (Re:Earth Terrain, OSM)
  are untested here. Run `pnpm dev` and open http://localhost:5173 to see them.

## Recommendation

Go ahead with 3DTilesRendererJS and takram as dependencies behind `src/compat/`.

- Open upstream PRs for the two takram fixes and for an overlay-material hook in 3DTilesRendererJS.
- Plan to vendor the atmosphere if upstream stalls.
- Make GPU overlay composition the first performance task, before any mobile measurement.

## Water, boats and clouds: design notes

The reasoning behind the sea, the boats and the cloud layer, moved here from the source so its comments stay short.

### Tile variation (`water/src/waves/tileVariation.ts`)

Each cascade is one periodic tile of waves, so on its own it repeats: from a few hundred metres up, the same crests
and the same foam come back on a grid. To break the grid, every cascade but the smallest is read twice: as itself,
and as a second copy `WAVE_TILE_VARIATION_SCALE` times larger and shifted by `WAVE_TILE_VARIATION_OFFSET`, whose
tiles fall on another grid. The two are mixed by weights that drift over a couple of tiles (`tileVariationWeights`),
so no two tiles hold the same mix. (The smallest, 2.1 m by default, is filtered to its mean a few metres from the
camera, and near it the close-up detail's turned copies already cover its repeats.)

The copy is the same sea scaled up: its heights and displacements times the scale, its slopes, their derivatives and
their mean square as they are. The weights (cos θ, sin θ / scale) keep the height variance, so the sea is as tall as
its sea state everywhere (the mesh's breaking cap, the probes and boats rely on it); where the copy shows, its slopes
are gentler by up to 1 / scale, and the slope variance it leaves out goes to the roughness, as a filtered cascade's.
The copy runs on the original's clock, so its waves, longer by the scale, move about 11 % faster than deep water's
would: invisible from the heights where the copy matters.

The two grids meet again wherever a point reads the same texel in both copies, every `scale / (scale − 1)` (about
5.2) tiles: there the copies match and would add up, so the weights give the first copy alone around those points.

### Depth and the waves (`water/src/waves/depth.ts`)

How the depth shapes the waves of each cascade: a wave feels the bottom where the water is shallower than about half
its wavelength, so over the shallows the long waves change while the short chop runs on as in deep water.

- The wind's sea takes the TMA spectrum (Bouws et al. 1985, as Horvath 2015 uses it for graphics): JONSWAP times
  Kitaigorodskii's depth function φ(ω, h) (Kitaigorodskii, Krasitskii & Zaslavskii 1975), the share of its energy a
  saturated sea keeps at the depth. φ = Ks² tanh³(kh): the linear shoaling (Ks²) is in it already, and the tanh³ is
  the steepness a shallower, shorter wave can hold.
- A swell, far from saturated, keeps its energy flux instead: its height grows by the linear shoaling coefficient Ks
  (Green's law in the shallows), until it breaks.
- Both are capped by the depth-limited breaking (McCowan), on the whole sea's height after the depth shaped it.

Each cascade is shaped as one wave: its wind sea at its wind sea's energy-weighted mean wavenumber, its swell at the
swell's (`WaveCascade.windMeanWavenumber`, `swellMeanWavenumber`, from the spectrum when the sea state changes).

### Interactive waves (`water/src/waves/interaction.ts`)

The math of the interactive waves (`WaveInteraction`), shared by the GPU and a CPU reference: Tessendorf's eWave (2014),
the exact solution of linear deep-water waves on a grid, one step at a time in Fourier space, forced by moving pressure
patches (Havelock's model of a ship, as Darmon, Benzaquen and Raphaël 2014 use it). Deep water's dispersion is what
draws a wake's Kelvin pattern (its arms at 19.47° at low Froude numbers, narrower as the boat speeds up), so it comes
out of the step itself, for any course, turns and crossing wakes included.

The state is the surface's height h and its velocity potential φ at the surface, per texel. Per wavenumber k, with
ω = √(g k), a step of Δt is exact whatever Δt:

  h' = cos(ωΔt) h + (k / ω) sin(ωΔt) φ
  φ' = cos(ωΔt) φ - (g / ω) sin(ωΔt) h

and a pressure p on the surface lowers φ by Δt p / ρ beforehand (∂φ/∂t = -g h - p / ρ, linearised Bernoulli).

### The GPU wave field (`water/src/waves/WaveComputeField.ts`)

The wave field's per-frame work moved to the GPU (WebGPU compute): the spectrum advanced in time and four real fields
transformed by inverse FFTs, for every cascade at once, in 2 dispatches (then one small one per mip level). Besides
the slopes it transforms what the CPU path cannot afford: the derivatives of the waves' horizontal displacement
(Tessendorf's choppy waves), whose Jacobian shows where the sea folds over and breaks, and the height. The spectrum itself still comes from `WaveField`.

The transform is the CPU's (`fft.ts`), radix 2 with the bit reversal folded into the first stage's reads, its stages
taken two at a time (`createFourierStages`). Each direction is one dispatch whose workgroups transform a line each in
workgroup memory: the row pass advances the spectrum as it reads it, the column pass writes the textures and the foam
as it finishes, so the only buffers between them are the row pass's output.

The foam is carried from frame to frame, semi-Lagrangian (Stam 1999): each texel gathers the previous frame's foam
where the surface drift brought its water from, blurred a little as the bubbles spread, then fades it and adds what
breaks now. The texture coordinates already follow the water's orbits (fragments sample where a point lay before the
choppy displacement moved it), so the drift is all that moves it across the grid. The previous frame's foam is the
other half of a ping-pong buffer, as gathering neighbours from the half being written would race.

The surface and foam textures carry mip chains, built after the transform by one small dispatch a level (each texel
the mean of the 2 × 2 above it, every cascade at once), with the square of the slopes in the foam texture's w: a
fragment far away reads the slopes' mean and their mean square at the level of its footprint, and the difference is
the slope variance inside the pixel (LEAN mapping, `slopeFiltering.ts`).

### Surf refraction on the GPU (`water/src/waves/WaveSurfRefraction.ts`)

The surf's refraction on the GPU (`surfRefraction.ts` has the maths): the eikonal of the swell's phase over the depth
cache's map, coarsened by `SURF_REFRACTION_COARSENING` (192 samples a side for the mesh's default 768 texels), solved
after each redraw of the cache in `surfRefractionIterations` dispatches of one iteration each over every sample, in
place (asynchronous Jacobi: a sample may read neighbours this dispatch already updated, which only speeds it up),
`SURF_REFRACTION_ITERATIONS_PER_FRAME` a frame. The solve reads the depth once, at its start, into its own square, so
the cache may scroll or redraw meanwhile (another solve then follows); the last solve stays in use until the next is
done, and its phase is anchored to the plane (the plane wave `k₀ d·x` with `x` the plane's own), so crests stay put as
the square moves. Then the way the waves run, and two passes that carry the phase a sample onto land (extrapolated
along its gradient), so the filtered field holds up to the shore at the map's full resolution.

Beyond the edges the swell comes in over, the ghosts (`surfRefractionEdgeGhosts`, four one-thread dispatches walking
along the edges) carry the phase refracted along each edge, so a coast crossing one meets the swell as inside. The
published solve hands over to the fallback by height near its square's edge and crossfades from the one before over
`SURF_REFRACTION_TRANSITION_SECONDS` (`sample`'s `presence`); when the plane is laid again it moves along with it.

Cost per solve on the default map: 1 + 4 + 384 + 3 dispatches over 36 864 samples (14.2 million sample iterations,
and 4 × 192 along the edges), over 12 frames; nothing between solves. One float RGBA texture of 192² (576 KiB) holds
the result.

### WaveInteraction: the GPU step

Waves that pressures on the water make (boats' wakes), on the wave mesh: Tessendorf's eWave (`interaction.ts`), a
square of `WAVE_INTERACTION_LENGTH_METERS` laid on the wave plane near the camera, stepped exactly in Fourier space on
the GPU. Each step is four dispatches of the wind waves' own transform (`fourierPass`): rows and columns forward, the
pressures, the sponge at its edges and the scroll folded into the first one's reads; rows and columns back, the step
per wavenumber folded into the first one's reads and the slopes taken there in Fourier space. The last writes a texture
(height, slopes, foam) the mesh's vertices and pixels read once each.

The square follows the camera like a clipmap, by whole texels, only when it strays an eighth of its side; it sleeps
(no work, nothing drawn) when no pressure has been over it for `WAVE_INTERACTION_SLEEP_SECONDS`. Its GPU resources
are made on first use, so a sea without pressures costs nothing.

Its waves break where they steepen (`WAVE_INTERACTION_BREAKING_SLOPES`) and the pressures leave foam
(`foamPerSecond`); the foam fades over `WAVE_INTERACTION_FOAM_LIFETIME_SECONDS`.

### WaveDepthCache: the ground under the wave mesh

Internal. A map of the ground under the wave mesh, drawn from above (Crest's "sea floor depth cache"): per texel, whether the
terrain is water there, the water's level and the seafloor's depth. The mesh reads it to draw only over water, at the
water's own level, and to calm its waves in the shallows; the terrain's sea gives way under the mesh by the same map, so
the two never leave a gap.

The level is the water's own surface as the terrain gives it (`terrainWaterLevelMeters`): sea level for water from
elevation (a raster DEM, its seafloor drawn or flattened), the drawn height under a quantized mesh's mask, so a lake
below sea level (the Dead Sea) or a sea on the geoid comes out right. Only flat water counts: a coarse tile's coastal
triangles climb into the land under the mask, so the water near a coast takes the level of the nearest flat water
instead, and the land near the water takes it too, so the mesh does not climb the beach.

It covers the mesh's outer ring and scrolls with it, as a clipmap (Crest's LOD data): its textures wrap round a fixed
extent of the plane (a point's texel is `fract(plane / extent)`), so when the ring moves (the camera crosses two of its
cells) only the strips it uncovered are drawn, at most two (an L), each from a camera over it alone, and the rest stays
where it is. The whole square is drawn again when the cells change size, the plane is laid again, the move is longer
than the square or tiles change (at most every `WAVE_DEPTH_CACHE_REFRESH_SECONDS`). Either way the shore pass runs
over the whole square after: twenty-two compute dispatches, after one or two copies of the strips drawn (four with the
bathymetry; outside `computeNodes`, so outside `gpuTimes`). Half floats, filtered: two samples a vertex (the ground and
the shore). It also keeps the distance and way to the nearest shore, for the surf.

### The depth cache's water level

The water's level comes from its flat parts only. A quantized mesh's coastal triangles climb into the land under its
water mask, the more the coarser the tile, so the last water texels can stand metres above the sea; skirts in the
cracks between tiles hold their top's level. Flat water (each neighbour water within a few centimetres) is the
water's surface: a raster DEM's sea (all at sea level, its seafloor drawn or flattened), a quantized mesh's sea on
the geoid, a lake. The level is then spread to every texel without one (water near the coasts, and the land beside
them) in passes of doubling steps: each takes the lowest level found at the step, so the nearest flat water wins, out
to 63 texels (`createLevelKernels` in `packages/water/src/waves/depthCacheKernels.ts`).

### WaveMesh: the surf

`surfCourse`: Where the surf's crests lie and which way they run at a point of the plane. Refracted (`refraction`, once solved over
the point): the swell's phase from offshore, its crests bent towards the shallows, round headlands and into bays, and
faded where no ray reaches (behind an island). Else, as a fallback, a train running straight at the nearest shore,
its phase following a beach's slope from it (`surfPhase`) so its crests keep their spacing. The two hand over by
height, never by phase: `reach` dips to 0 where the refraction's `presence` crosses one half (near its square's edge,
and through the crossfade when a solve is published). The phase falls along the way the waves run (`towards`):
crests are where `phase + ω t` is a whole number of turns.

`surfAt`: The surf at a point of the plane: a train of waves coming in along `surfCourse` (refracted from offshore, or running
straight at the nearest shore before a solve), shortening and steepening over the shallows (Eckart's dispersion and the shoaling of their
energy flux), leaning forward, then breaking where they would stand taller than `WAVE_BREAKING_DEPTH_RATIO` of the
depth, beyond which they shrink with it. It fades in where the water is shallower than half its wavelength (where
waves start to feel the bottom), out where the vertices lie too far apart to draw it (`spacingMeters`) and behind
land no ray of it reaches. Its height and breaking follow the depth itself.

### WaveMesh: rings around the camera

The sea's surface near the camera as geometry, moved by the waves: rings of cells around a point ahead of the camera
along its view (`lookAhead`, so the detail lies where it looks rather than under and behind it), each twice the
size of the one inside it (geometry clipmaps, Losasso & Hoppe 2004, as ocean renderers such as Crest lay them), so the
detail per pixel is about even from the camera's feet to the mesh's edge. Each ring snaps to its own cells as the
camera moves, so its vertices sample the waves at fixed places and never swim; the outer part of each ring morphs its
odd vertices onto the next ring's grid, so rings meet without cracks or pops. The innermost cell scales with the
camera's height (about a 96th of it, a power of two, from `WAVE_MESH_MINIMUM_CELL_METERS`, 1.6 cm, so right at the
water the short chop becomes geometry). Vertices move by the GPU's displacement (height and the choppy waves'
pull towards the crests); the fragments shade from the slopes, sampled per pixel. The outer ring flattens to the plane,
where the terrain's sea takes over (`coverage`), with the Earth's curvature applied, so the two meet seamlessly.

Only the blocks of each ring (a 4 × 4 grid, `WaveMeshBlock`) that can be in the view of the camera passed to `update`
are drawn, as geometry groups of its one material: any other camera drawing the mesh (a reflection, a shadow) sees only
what that camera sees.

Needs the GPU path (`WaveSurface.compute`): without it, nothing displaces and the mesh is hidden.

### WaveMesh: the seafloor shown through the water

The seafloor shown through the water: the bathymetry's or the terrain's where they hold the depth, else the shore's
slope. Its depth stays the slope's where the shore is half known, so the weights alone fade it. The terrain's sea
beyond the mesh shows the terrain's depth too, but neither the bathymetry nor the slope: those fade with the mesh.
Its depth takes the bathymetry's with the camera's height too (`shallowsWeight`): high up, where the mesh is about
to give way to the terrain's sea, it shows the terrain's depth that sea shows.

### WaveSurface: the plane on the globe

The wave field laid on the globe: a flat plane tangent to the ellipsoid under the camera, on which the cascades tile.
A fragment's place on it comes from its camera-relative position (exact under the renderer's `highPrecision`) and
the camera's offset from the plane's anchor (64-bit, on the CPU), so the waves hold still to the millimetre anywhere on
Earth. On the GPU path each cascade is read at the mip level of the pixel's footprint, its slopes filtered with their
variance (LEAN mapping, `slopeFiltering.ts`): what a pixel covers but cannot draw becomes roughness, texel by texel,
and nothing shimmers. On the CPU path, whose texture has no mips, each cascade fades out where a pixel covers several
of its texels instead, and the roughness takes back its average slope variance.

### WaveSurface: sampling the waves

How the waves curve over a point of the seafloor: the Laplacian of their height (∂²h/∂x² + ∂²h/∂y², per metre),
what focuses sunlight into caustics, where the surface sent the light that lands at `plane`. A ray through a surface
of slope s lands `displacementPerSlopeMeters` × s along the plane from where it crossed it (the caustics' focusing
times the depth), so the curvature is read back there, one step from the slope at `plane`: without that step, the
bright foci, which gather light from wide stretches of the surface, would be drawn as wide as those stretches.

It comes from the slopes of the shortest cascades, where curvature lives (it grows as the square of the
wavenumber), differenced over `baselineMeters` (at least a texel), which smooths away the waves shorter than it;
each cascade fades out where the baseline passes a sixteenth of its tile. The two shortest with `detail`, the
shortest alone without: four reads a cascade (eight but for the smallest, read as two copies), at an explicit level, so callable inside a branch.


The waves at a point of the plane (metres east and north of the anchor), in a fragment shader: each cascade read at
the mip level of the fragment's footprint on the plane, the slope variance inside the pixel given back to the
roughness (on the CPU path, faded out where the footprint covers several of its texels). Only where the waves show (on, and near
enough for the largest cascade) and `where` holds does it sample anything: elsewhere the fragment skips the work,
with no slope and the whitecap share as foam. With `depthMeters`, the water's depth there, each cascade's slopes
scale by its `depthWeights`, at most 1: the long waves flatten over the shallows as the mesh's do, and the swell's
shoaling, which the mesh caps by its breaking, never steepens them past deep water's.

### Surf refraction: the eikonal

The surf's refraction: the phase of a swell coming in from open water at one direction, over the depth cache's map, as
the eikonal equation of geometrical optics gives it for water waves, `|∇φ| = k(h)` with `k(h)` from the linear
dispersion relation `ω² = g k tanh(k h)`. The crests (`φ − ω t` constant) slow where the water shallows, so they bend
towards the shallows: they turn to lie along the coast, wrap round headlands and fan into bays, and keep the phase the
swell had offshore. Its gradient's direction is the way the waves run.

Solved by fixed-point iterations of Godunov's upwind update (the local solver of Zhao 2005's fast sweeping and of Jeong
& Whitaker 2008's fast iterative method, which runs it on every texel at once on the GPU), seeded by the swell's plane
wave `φ = k₀ d·x`: it is exact in deep water, so only the shallows and what lies beyond them need iterations, and as
the shallows only ever slow the waves it lies below the solution everywhere, so the iterations rise to it monotonically
whatever their order. The phase is kept as its deviation from that plane wave, `ψ = φ − k₀ d·x`, which stays small
where the phase itself grows by thousands of radians across the map.

A second field, `lit`, says how much of the swell reaches each texel: 1 where it comes in, 0 on land, carried along the
rays (upwind, as the phase). In deep water the rays run straight along the swell's direction, so land casts a shadow
there; in the shallows they follow the phase's gradient, so the waves refracted round an island or a headland still
arrive. Behind an island in deep water the eikonal's front still creeps round (its viscosity solution has no shadow),
but no ray does: diffraction is not modelled, so the surf fades there.

Shared by the GPU's iterations (`WaveSurfRefraction`) and the CPU's reference (`solveSurfRefraction`) through a generic
arithmetic, as the foam's gather weights are.

### Water: the plugin

A physically based sea for the terrain, as a plugin: install it with
`earth.addPlugin(water)` or `<Water>` from `@earthkit/water/react`, whose `useWater` reads its state. It shades wherever `terrainWaterMask` says the
terrain is water, over the imagery and any terrain style:

- The colour comes from the water's optics: absorption and scattering of seawater, phytoplankton (chlorophyll) and
  dissolved matter, so clear ocean is deep blue and productive coasts green-blue. Shallow water shows the seafloor.
- The gloss comes from the wind (Cox & Munk), so under `<Atmosphere>` the sea mirrors the sky with Fresnel and the
  sun's glint widens as the wind rises; whitecaps pale a windy sea.
- Near the camera, waves from a JONSWAP spectrum (wind, fetch, temperature, salinity) simulated by FFT tilt the
  surface, and the roughness hands their slopes over to the wind's gloss farther off.
- On the flat map the sea takes a map colour, as the terrain is drawn unlit there.

Changing the settings (`setSettings`) updates uniforms only: no shader rebuild, no tile reload.

### Water and terrain at rest

A sea or sky that animates asks for every frame, camera still or not. Two costs stop when they can change nothing:

- `SettledSelectionPlugin` skips the terrain's tile selection three updates after the last change of the camera, the view or
  the tiles. It keeps selecting while `tiles.isLoading`: only a full selection clears it, once the download queues (shared
  with every other tileset) are idle. One selection in 30 updates still runs, for a field an app sets with no event.
- The waves rest while `Terrain.waterInView` is false and no probe, boat or pressure needs them: their clock runs on, the
  mesh is hidden but keeps its shallows, and the first update after steps at once.

### Water: the seafloor through the waves

The seafloor seen through the waves at a fragment of the mesh, packed: its depth where the refracted view ray meets
it (x, metres), and the sunlight the waves focus there (y, times a flat sea's: the caustics).

- Refraction: the view ray bends at the wave's surface (Snell, `refractedSeafloorOffsetNode`) and meets the seafloor
  depth × tan of its angle away, in one step (as Crest's and Unreal's single layer water). The seafloor's depth there
  comes from the depth's gradient along the plane (from the pixel's derivatives: no texture read).
- Caustics: where the sun's ray to that point of the seafloor crossed the surface, the waves' curvature
  (`WaveSurface.sampleCurvature`) focuses or spreads it, 1 / |Jacobian| of the refracted rays (`causticIntensityNode`),
  smoothed over the sun's disc and the water's forward scattering at that depth (`CAUSTIC_SPREAD_RADIANS`) and over
  the pixel. They fade out from 10 m to 20 m deep, in a sun shadow,
  and with the sky's share of the light, which no wave focuses.

Both run only where the seafloor shows (`seafloorVisibleDepthMeters`): no cost over deep water; the caustics read four
texels a cascade (two cascades with `detail`, one without), and none below 20 m.

### Clouds: beer-powder

Beer-powder, after Schneider 2015: a cloud's thin edges have had little light scattered into them yet, so
its creases and rims turned from the light read darker; seen towards the light, the forward lobe hides it.
From the local density alone (not faded with the far layer, and the same at any thickness), and divided by
its mean over a cloud's rounded top, so it only moves light from the edges to the cores: a thick cloud seen
from above still reflects as the flat layer does.

### Clouds: the volume's light

The light march towards the sun takes geometric steps along the ray (lightweightvk_ai): three, each 3.6 times longer,
reaching 2.5 km, so a point sees the head above it, at any distance from the camera. It took six of 1.9 up to 12 km and
two past it, which drew a sharp line where the light changed. Against sixteen steps (cumulus of 20 km from above at 40 km,
mean brightness of 255, near clouds and those past 12 km): six -3.7 and -0.2, four (2.62) -15.0 and -0.5, three -3.6 and
-0.1. Three cost 1.4 ms less than six there (20.7 against 22.1 ms, Mac M4, Retina, half resolution).
The phase has three lobes (0.5 at g 0.8, 0.4 at g -0.25, 0.1 at g 0.97); the narrow one is the silver lining of thin
cloud against the sun. What looked flat before was the light scattered past the octaves (isotropic) reaching too deep
and the sky lighting the bases nearly as much as the tops: the remainder's optical depth scale went from 1/8 to 1/4,
the bases' skylight from 0.35 to 0.2 of the tops', and the cloud above dims the skylight twice as fast (0.5).
The `rest` path past the steps still counts their reach again at the mean density (at most 1.5 km), except in heaped clouds (see
"the volume's shape"): a fade band seen from above is the place to look for a seam. So is the narrow lobe against the sun (12 times the old peak; the far layer's lobe is 0.6).

### Clouds: rain shafts

AllWeatherJS hangs grey veils under its showers. Ours (`rainShafts.ts`) march a pixel's ray under the base, out to the
scene, the base or 40 km, in 10 steps closer together near the camera (at u², dithered and rebuilt over frames as the
clouds are). Each step reads the far layer's density straight above, at a 0.4 km footprint and at most 3 octaves (cells, not lumps),
under the weather's coverage read once over the camera (it changes mostly over hundreds of kilometres, its finest octaves
tens: a far shaft may rain under slightly different cover than its cloud); it rains from 0.25 and is heaviest at 0.6, as the layer's densities run 0.3 to 0.6 at that footprint. Rain extinguishes at
`ln 50 / showerVisibilityMeters` (Koschmieder) times that share, times streaks (Perlin noise, 0.6 km across, six times taller down the fall) and a fade
that lets weak rain evaporate before the ground. Light: the irradiance at the base over the camera, through the cell above
at four times its depth (a raining cell is thicker than the mean), times 0.4 of a white diffuser's (drops scatter forward).
They have their own low-resolution pass, composed over
the terrain in front of the layer too, where the clouds' pass draws nothing. The pass renders only while it rains under the base.
They fade on the flat map only, not near the base as the clouds do: the rain presets' bases are 600 to 800 m up. Through the fixtures' haze they darken the horizon by about 30 levels at a visibility of 1.5 km. Not
drawn from above the base yet. The weather maps its rate: rain 0.25 R^0.63 per km, snow about 1.3 S^0.7.

Where nothing is drawn below the horizon (the ground has not loaded yet), a ray stops 110 m under the ellipsoid, below any ocean: it used to run 40 km underground, and the rain
there covered the lower half of the picture in pale grey until the ground came. At the ellipsoid itself, the sky just over a sea that lies under it would lose its rain. The pale
bluish band that stays under the horizon is meant: rain a few kilometres off, seen through air that is thicker in blue.

### Clouds: dense volume

Compared with AllWeatherJS's cumulus, ours read as flat cotton: from the ground the 2nd to 98th luminance percentiles
of the sky spanned 182 to 233 (theirs 100 to 236), bases as bright as the pale sky. The volume used the far layer's
optical depth, 32 over the thickness, about a third of a real 1.5 km cumulus'. `VOLUME_EXTINCTION_SCALE` (3) raises the
volume's alone; the far layer keeps its two-stream calibration. The `rest` path then darkened the tops seen from above
(it counts the layer's envelope above a point, not the cell's), so its extinction runs from the far layer's at the
envelope's top to the volume's at the base (the square of the depth share): the mean over the gaps at the far layer's
density near the tops, at the volume's deep inside. The skylight and the ground's light keep the full, denser mean on
purpose: the cloud above (and, for the ground's light, below) dims them three times faster, which is most of what turns the bases grey-blue. Measured on the fixtures at 10:00 local: from below 138 to 224 (bases grey-blue, sunlit
lumps white), from above the 98th percentile 233 against 236 before (the tops as white).

### Clouds: inside a deck

Three times denser, the volume went black inside a rain deck: at 780 and 950 m in the rain preset the picture's mean was
about 5 of 255. The octaves, their remainder and the skylight all fall exponentially with the optical depth (up to about 96), and
their light is gone some twenty optical depths in. Real cloud barely absorbs: light diffuses down through it, and falls about in a line. `diffuseLightInside`
adds that light, the two-stream (Eddington) mean radiance over a dark ground, `T (2 + 3(1-g)τ_below) / 4π` of the light
on the deck, with `T` the far layer's `diffuseTransmittance` over the whole depth. The same views now read 200 and about 225, and the rain
deck's base from 500 m 175 instead of 132. It comes in with the square of `1 - exp(-τ_above / 16)`, or the tops lost their
relief (tried at 1/4, and without the square). Stratocumulus was black inside too (0 at 1,150 m in the overcast preset, 215 now), but its lumps
are seen from above well under the envelope's top: there the light also fades with height (from 0.2 to 0.8 of the top), or the whole deck
turned white.

Everywhere in cumulus, it paled the grey-blue bases and flanks they show from outside. Left out, they stayed dark inside: 82 to 85 at 2,000 and
2,300 m in the storm preset, about 110 in fair weather's. From inside a cloud nothing past a few hundred metres shows, so the light now fades in cumulus with the distance
from the camera (`CUMULUS_INSIDE_REACH_KILOMETERS`, e-folding over 200 m) and not with height, as no lumps are seen from above there: 190 and 194 in the storm, about 180 in fair
weather, and `'varied'` clouds blend the two by how heaped they are. It goes by the distance alone, so a base or a
flank within a few hundred metres pales a little from clear air too: fair clouds looked at from
900 m under their base average 0.3 of 255 apart, 0.6 from 400 m, and 9 from 50 m, where the base fills the view.

The lights are taken once per ray, at its middle. From outside, a ray that crosses the whole layer has it at mid-height, but from inside, the rays that climb had
it high in the cloud and those that go down low: in a storm's haze the picture stepped along the horizon, 5 levels at midday and 11
in blue with a low sun. The middle is now moved to mid-height; late in the afternoon, inside a storm at 2,300 m also reads 162 instead of 147.

### Clouds: the cloud around a point

An effect inside a cloud needs its thickness and light on the CPU. Aeronautic worked them out from copies of our density constants, for a whole deck
at once. `CloudProbe` instead draws the volume's own field and light at one point into a target of two pixels and reads it back, so it cannot
drift from what is drawn, and sees the single clouds: in the check's deck its 0.192 per metre is the 0.56 that `createTransmittanceAlongRay` lets through
over 3 m. A copy of the field on the CPU was left out: it is some 300 lines of shader, `mx_noise_float` included, to keep in step. The reading is a
frame or two late, which a cloud's hundreds of metres do not show. Its light scatters evenly all round, without the sun's first octave,
which an effect adds itself with its own phase function, dimmed by the reading's share of the sun. From under the clouds, the sun's share is taken where its ray meets their base.

### Clouds: lightning inside

`Lightning` brightened the whole sky from one side. A flash now has a place in the storm, and each lit step of the volume adds its light:
over the squared distance (at least 300 m, the channel is long), through `cloudDiffuseTransmittance` with half of the way taken as cloud, as in Aeronautic's
storms, scattered evenly. No shadow steps towards it: the cost is a few operations per flash and lit step, in a branch by a uniform, and nothing is
built in until a layer's first flash. Its strength goes by the exposure, as the flare's, not by the 2.3 GW measured for a stroke, which would not show by
day. The flare over the sky stays at 0.3 for the light that scatters wide. The far layer past the volume and the clouds' reflection are not lit. Not timed on a GPU.

### Clouds: the wind's direction

The wind turned the clouds about the poles, so they only went east or west, and at `cos(latitude)` of its speed. `CloudWind` now keeps the turn as a quaternion, sent
to the shaders as a matrix. Each step turns about one axis: the pole for the wind's eastward part, faster by the camera's latitude so that the speed is
right there, and the west at the camera for its northward part. A great circle along the wind would have done with one axis, but carries a coverage map's clouds
to other latitudes in a plain west wind. Both parts in one turn, so the wind blown back by the date ends where it began, for a camera that stayed. The cirrus' fibres run around
the same axis, fixed when the direction changes: following the camera, they would slide over the sky. Read by
probes on both backends, 5 km of south wind moves the same clouds 5 km north.

### Clouds: placed storms

`StormClouds` is a cloud layer whose field is a list of storms instead of noise: `StormShading` overrides `CloudShading`'s field, so the march, the light, the
shadow, the reflection and the probes are the layer's own, and `Clouds` pays nothing for it. Its shapes are depths
in kilometres (`stormShapes.ts`), 0 at their surface, that the shape noise and the detail noise push out and in by up to 1.5 km: the same billows whatever
the size, where a share of a density gave a smooth pillar with holes.

- The tower is a dome `1 - r² - h⁴`, leaning with the wind aloft, with four smaller ones against it: three lower and lower upwind and to one side (the flanking
  line) and a shoulder over the rain, that drifts with it. About as wide as deep (Stull, "Practical Meteorology", ch. 14); the first version was half as wide, a pillar.
- The anvil is flat on top, under the tropopause, and a wedge below: up to twice `anvilThicknessMeters` where the tower flares into it, a third at its rim. CloudSat
  sees anvils 95 km wide and 6.4 km thick over pedestals 11 km wide (ACPD, doi 10.5194/acp-2015-271); the first one was a lens apart from its tower. Its fibres are drawn out
  four times along the wind and change little with height, else its edge has shelves.
  The detail noise does not carve it (`CloudEnvelope.carving`): of a thin rim it left only its peaks, white dots 200 m wide in the sky.
- The light looks through the plain shapes in two reads up to 9 km towards the sun, past the march's own steps, where the layer's mean path (straight up through the
  cover) greyed the sunlit side under an anvil. It stops at 2 km of cloud: beyond, the shaded side turned the sky's blue. The skylight is dimmed by the depth inside.

One storm is read for the noise, whatever their number. Each ray is narrowed first to the cylinder of the storm's towers and the slab of its anvil, so its 64 to 96 steps
fall in the cloud and not in the clear air around, and the volume may reach 400 km: past the volume of a layer, a height field would fill the air
under an anvil. A step works out a storm's
towers and its anvil only near them. On an Apple M4 (1920×1080, high quality, median frame interval, 1.8 ms with none) one storm takes a frame to 3.0 ms and eight in a line to 6.4 from the ground and 6.1 from
the air, against 2.9, 6.2 and 4.6 for the first, plainer version; low quality takes about 1.1 ms off eight. Not timed on a phone.

### Weather: storms that live

`Storm` (`@earthkit/weather`) sets one `CloudStorm` from its age alone (`stormAtAge`, a pure function), so scrubbing the date back gives the same storm. Its stages are Byers
and Braham's. The tower climbs at half its updraft's speed, as a thermal does; it overshoots the tropopause by the updraft over the stratosphere's buoyancy frequency
(25 m/s: 1.25 km); it flashes as Price and Rind's `3.44e-5 H^4.9` a minute; its anvil spreads at 10 m/s and is held over its tower (half its radius at most
downwind). The half hour it takes to fade, the anvil's hour and its 10 m/s are estimates. The flashes run in real time: a
Poisson process that waits for an exponential share of the flashes due, so the rate can change each frame.

### Clouds: bands

A `CloudBand` replaces a layer's local cover (`CloudShading.bandedCoverage`, which every reader of the field goes through) ahead of a great circle: the distance is
`R asin(p · ahead)`, one dot product per band. A coverage map could do it too, but at 20 km a texel, and uploaded again as it moves. Where the cover is 0 the noise's
peaks still make a few clouds (`coverageThreshold` leaves about a tenth), and a layer with `coverage: 0` was clear only because it was not drawn: under a band, or around
one in a clear layer, covers below 0.1 are taken down to -0.5, past the noise's highest peak. The marches read the weather three times along a ray but the bands at
every step, as one may be narrower than the ray is long.

### Weather: fronts

A front is not a layer of its own: `FrontClouds` puts bands (`CloudBand`) in the app's layers, by their height, and `squallLine` returns the settings of ordinary `Storm`s. Every part
travels with `StormTravel` from the same place, heading and speed, so they stay together without knowing of each other,
given the same `date` (without one each starts as it is added). The reaches follow the Norwegian model with
shorter cirrus (800 km, not 1000), so that a front fits a map of a country. New cells do not form ahead of the line as in Aeronautic: 8 storms are drawn at once, and
the dying ones would take half of them, so the line's storms last instead. Drawn 14 km apart, 11 km wide, they looked like the piers of a bridge; 9 km apart they run together, with their flanking towers between them.

### Clouds: silhouettes

The clouds are drawn at a third or half of the resolution, each ray up to the scene's depth. Blended across an object's edge, the
sky beside it lost its clouds: a stepped outline, sky blue since the sky between drawn clouds stays clear. The rebuild
(`CloudTemporalNode.keepToOneSide`) now compares the scene's distance at the pixel with the one each low-resolution ray around it met, and
blends and clamps the history to those on its own side. The depth is only read where the coverage around the pixel changes by over 0.01 (at 0.06, a thin sunlit veil left lines on a dark object in a turn), so a clear
sky or the inside of a deck costs nothing more; a cloud's own edge costs eight depth reads, and the nine rays are only blended where one of seven
saw something else: the nearest, the next on each axis on the pixel's side, and the corners of all that the blend reads, two rays away on that
side. Looked for one ray away only, a turn of 3° a frame left pale dots of cloud on an object, near its edges (76 pixels of a cross, 3 now). A sliver thinner than a low-resolution pixel may find no ray on its side, and keeps the blend and its history; one of a few pixels at a slant can slip between the seven rays and keep a faint fringe. The lower gate cost nothing that shows in GPU time on an M4 (within 0.2 ms at 1920 × 1080), where no pixel of the cross was left in five runs. The rain shafts are rebuilt the same way.

### Clouds: in motion

The rebuild has to know how far away a pixel's clouds are to find them in the frame before. It took the layer's entry point plus 1.5 km, so from
inside a layer every cloud was at 1.5 km: in flight the history of the farther ones missed, was clamped to the low-resolution
frame, and their edges turned to steps that vanished once the camera stood still. The clouds' pass now also writes the distance of the cloud each ray mostly shows
(`CloudVolume.seenKilometers`, half float, a second target), and the rebuild takes the nearest of five rays, so that an edge goes with its cloud and not with the sky.
At 9 m a frame among cumulus (`clouds/motion`), 164 pixels of 144,000 are over 12 of 255 off the picture at rest, against 2,123; in the mist of a cloud, 114 against 1,013.
Two things failed first: the mean distance, which mist around the camera pulls away from the cloud seen through it, and true distances under 1.5 km, which differ from pixel to
pixel in mist and left its grain (8,485 pixels). Nearer clouds are still taken to be 1.5 km away. Not timed on a GPU: a second target at the clouds' resolution, and five reads per pixel.

### Clouds: see-through objects

The clouds go by the opaque depth, so they were drawn over the translucent layer (`TRANSLUCENT_LAYER`), which is composed
first. Composing it after the clouds would only turn the fault round, seen from above a deck. The translucent pass now leaves its light and distance in shader
variables (`getTranslucentOnScreen`), and `composeCloudLayer` treats them as one more layer, in front of the clouds that start past it, pixel by pixel. Inside a
layer the clouds are both before and behind the object, and only their sum is known: its share in front fades over 300 m. Objects off that layer still
vanish, as nothing says where they are.

### Clouds: the clear sky between them

The atmosphere's overcast (`sunOcclusion`) also turned the background sky towards the deck's flat grey by the cover over
the camera, and dimmed the sun, the Moon and the stars, even where the clouds drew gaps: at 42 % cumulus the sky 50°
up read (139, 140, 154) against (103, 127, 161) with no cloud layer, where AllWeatherJS's is a deep blue. That mix stands
in for clouds nobody draws. `Atmosphere.drawnCloudShare`, which `@earthkit/clouds` sets, leaves it to the clouds that do
not show: a layer still compiling counts as undrawn, and so does the part of a flat sheet faded out within 1.5 km of the
camera (a storm's base at 800 m, from the ground at `'high'`: 38 % shows). Drawn, the same pixel reads (103, 127, 161).

The sun's disc and the Moon still fade by the whole cover: a cloud's opacity comes from its diffuse transmittance and
never reaches 1, and 1 % of the disc would show through an unbroken deck. The haze, the skylight and the reflections
(`getSkyRadiance`) keep the overcast's light. A reflection that draws the clouds itself, from their sky layer map, passes
`layersDrawn` and mirrors clear sky in the gaps; while the map is not ready it is 0 and the reflection stays overcast.

Near the horizon the gap is not clear: the ray runs for tens of kilometres through air the deck shades. With that air lit by
the sun, the sky between the ground and the farthest clouds was a pale line in a storm (244 of 255, 219 above and below).
`getOvercastHorizonHaze` lights it by the deck up to the deck's top, as the terrain's and the clouds' haze is, fully up to 6°
of elevation and not at all from 17°. The line then reads 220; in fair weather the sky there changes by 3 levels at most.
Under any overcast it costs those sky pixels one haze lookup, two by moonlight, as far terrain does; not timed on a GPU. A camera below the
ellipsoid keeps some of the line, by geometry about 0.15° at 20 m above the ground, and a sea's mirror (`getSkyRadiance`) still shows the sunlit haze in the gaps.

### Clouds: rain hazy or dark in the same view

Two causes, both in the `rain` weather, which stacks a stratus (top at 1,200 m) under an altostratus.

A camera between two decks must see only the upper one's grey, so a layer's shade was dropped once the camera passed its top: in one
frame at 1,200 m `sunOcclusion` went from 0.98 to 0.80, and the haze and the sky with it. `applyOvercast` now fades a lower layer's shade out over
the last 500 m under its top (or from its base, if it is thinner), and brings it back over 500 m above the highest top, for the ground below.
A layer counts as one over the others from 5 % of `sunOcclusion`, so an upper deck that comes or goes changes the light gradually too.

Under 25 fps `quality: 'auto'` gives up the volume, and a flat sheet fades out within 1.5 km of the camera. The background then stood in for it with
`getOvercastRadiance`, a deck of middling thickness, brighter than rain's; and the upper deck, still drawn, covered even that. From
500 m the top half of the sky went from 171 (of 255) to 192. `AtmosphereContext.undrawnDeckBrightness` darkens the stand-in by the
layers' own optical depth, and `hideBehindUndrawn` turns an upper layer towards it by the share of it the lower ones hide: 182 now. Both
give way to the haze near the horizon, by the air up to the deck: darker than that haze, they would meet the far terrain in a step. `storm`, one deck, reads 176 against 177.

### Clouds: torn edges

Up close the volume's clouds had smooth, solid outlines, where AllWeatherJS's fray. Their density was already saturated
(contrast 4) when the detail noise eroded it, so the noise moved a hard edge by a few metres; that noise ends where the
billows do (94 m), so nothing finer showed; and the light ignored it, so undersides were flat.

The density now stays unsaturated until it is eroded: 0 at the edge, rising past 1 inside, so it doubles as the depth
in the cloud. The detail noise (1.5 km tile) carves up to 1.5 densities, and a second read of it (0.3 km tile, its point
bent by the first so round cells draw out into wisps) up to 0.8 either way. What is left is thinned at its edge
(`VOLUME_EDGE_DENSITY`), so torn edges fade out. The creases between the bumps also lose some of the light and the bumps gather some, about the noise's mean:
as the noise eats the creases first, what is left gains a little, which makes up for its thinner edges. Stratus takes a quarter of all this: a sheet is smooth.

Each read fades out where its tile is finer than the pixel or the step, and both are skipped deeper inside a cloud than
the noise could reach (`VOLUME_DETAIL_REACH`), so the second read costs only near the camera and near an edge. The light
march still ignores the detail, but for the creases.

### Clouds: the gaps the sea mirrors

The sky layer map drew the flat layer, which covers a cumulus field's core in full (the volume's cells covered 60 % at
most then, 38 to 70 % now). Under a fair-weather field the map let through 0.2 % of the sky on average where the view showed separate clouds
with sky between them, so the sea mirrored a closed grey deck. Within the volume's range the map now takes its opacity
from the volume's own density (`volumeReflectionCover`: eight steps through the layer's height, without the detail
noise), under the flat layer's light: 26 % on average in the same place, with the high cirrus showing in the gaps. The sun's light
through a cloud counts by that opacity too. The map is 256 × 256 and redrawn when the clouds, the sun or the ground point under the
camera move (every frame in flight), so the sea's shader stays as it was. Only the qualities with a volume build this.

### Clouds: a shadow for each cloud

The sun shadow map read the flat layer, so a cumulus field dropped one wide shadow that matched none of its clouds. For heaped clouds it
now reads the cells (`cloudShadowTransmittance`), where the ray towards the sun meets the middle of the clouds' own height (a stratocumulus
reaches two fifths of the layer: met at the layer's middle, a sun at 20° dropped its shadow over a kilometre away). It is dark from a third of
the way into a cloud. Under a high sun it reads the cells once, with three octaves of the clouds' noise in place of the
quality's four or six; only where a sheet turns into heaped clouds are both read.

A low sun's ray travels for kilometres between the clouds' feet and their tops (11 km at 13° in a layer 2.5 km thick), and read at one height it
let more light through than the towers do. Past 2 km of travel (a sun under 37° for cumulus 1.5 km thick), and in full from 4 km, the shade is that of
8 heights, closer together lower down, where most clouds stand: each counts the clouds that still stand at it, and the deepest gives the shade. The two
shades are mixed, not the heights: heights still bunched together missed the low clouds, which got lighter as the sun sank. Two
heights share a reading of the clouds' noise, and the local cover is read once. At 13°, evenly spaced, 8 heights were 2 levels of 255 off 20 heights
with all their own readings (4 heights: 7, with torn shadows; one: 7), with or without the shared readings. Against 80 heights in a simulation on the
CPU (suns of 6° to 75°, covers of 0.25 to 0.75), the mean shade is about 0.1 too light at most from 4 km of travel on, but up to 0.2 under a sun of 6° in a layer 2.5 km
thick; before 4 km it stays with the one height's, up to 0.2 too light. The sun is followed down to 6°; lower, the shadows keep the way they had there. Drawing the
map (only when it changed) went from about 0.7 to between 1.0 and 1.8 ms under a low sun on an M4, a sparse field costing the most, and did not
change clearly under a high one (lowest of 240 redraws, beside other GPU work).

A texel over 0.9 km wide starts to blur the clouds, and one of 1.8 km holds none: there the shade is the clouds' average, their cover (less 0.035
for the soft rims) of a full shadow. A low sun's ray meets more than one cloud: 0.3 more for each kilometre it
travels under their tops past the first, 4.5 at most, taken as independent (fitted to the same simulation: 0.03 off the single clouds' shade on average,
0.16 at most). The map's far cascade is that coarse from about 5 km up, and the flat layer's core in its place left a
square of separate shadows around the camera in a dark field. The mean light then stays within about 0.03 up to texels of 2 km (worked out,
not measured on screen), and within 0.12 at 8 km, seen from over 10 km up, where the cover's own noise blurs. Light shafts are checked under stratus only. Past the volume's reach (200 km) the view still draws the core in full,
over a lighter shadow. Placed storms, stratus and a layer without a volume keep the flat layer's shadow.

### Clouds: the far layer's domes

The far layer is a height field, and its clouds stood as tall as their density, which barely varies inside a cloud: flat
plateaus with soft edges, lit as flat (up as the normal). They now stand as domes, x (2 - x) of the noise's margin
over the cover's threshold (full height two thirds of the spread in), never under a quarter of the density's height so
the soft edges stay findable. The hit the steps find reads the dome's height twice more across the tangent plane (two
pixels apart, with the hit's octaves; a loop, not three inlined noises), and its top is lit on that normal. The sheet,
drawn where the layer spans under two pixels, stays flat, so the slopes fade in from two to four pixels and the
handover keeps no seam. At a high sun the slopes change the light little and the tone mapping's shoulder hides most of
it; at a low sun the flanks turned from it shade, which is where it shows.

### Clouds: striding through clear air

Through clear air the march strides `VOLUME_CLEAR_STRIDE` steps at a time (on the same lattice of steps). A stride
that lands in a cloud steps back and walks into it step by step, and `VOLUME_CLEAR_STEPS_BEFORE_STRIDE` clear steps
in a row start striding again. Each stride still reads the clouds' columns, but a third as often in the gaps.
A stride never jumps past the ray's last step: a thin cloud at the end of the ray (a flat layer's clouds, looking
down onto them) would be skipped there for some step counts and not others, as rings around the camera.

### Clouds: single clouds to the horizon

The volume ended 50 km out, and a cumulus field past it was the far layer's: one flat sheet over its whole core. It now reaches 200 km, where a
3 km cloud is some 15 pixels wide. Its steps alone, spread over a ray that long, left the clouds 30 km away ragged when looking level with the layer. So
the first 50 km of a ray (`VOLUME_NEAR_STRETCH_KILOMETERS`) keep the quality's steps as they were, and even steps follow to the end
(`volumeSteps`), up to three quarters as many: 3 km each at `high`, 2 at `ultra`, 5 at `low`, which leaves its farthest clouds a little ragged. Only
rays nearly level with the layer are that long. The far steps never stride (`VOLUME_CLEAR_STRIDE`): in a simulation, strides of three passed over a
fifth of 8 km clouds at `high`. A layer seen from high above, whose rays are short, takes steps of about half a pixel on average, and at least 24. The weather and the clouds' type, read at three points of a ray, would have been 100 km apart:
they are read as the march goes, at most 25 km apart (`readAlongRay`), at about the same three points on a ray of 50 km. The light is taken halfway along the near
stretch, not the ray: the sun stands a degree lower every 111 km, so the farthest clouds of a level view are lit by a sun up to 1.6° off (no seam seen at
sunset). Clouds between the camera and a point behind them (`createTransmittanceAlongRay`) still count
over the first 50 km alone: its few steps would miss them over more. Storms, whose rays are narrowed to them, keep their steps.

Measured on an M4 at 1920 x 1080 beside other GPU work, in alternating bursts (compare the pairs only): the clouds from 5.6 km up went from 5.4 to
5.9 ms at `high`, from 300 m under them they stayed at 6.0, and from 100 km up, where the volume used to be off, they went from 2.6 to 6.4 ms, and
from 2.4 to 6.2 at `low`. Leaving steps no longer than a pixel whole inside clouds saved 4 % there (software renderer) and greyed the clouds: most of
that view is clear air.

### Clouds: the cloud noise along a ray

The noise that says where the layer's clouds stand is three octaves of Perlin noise, and reading all three rather than
one at each step was about a third of the volume's march (M4, weather example at ultra: 21.5 ms against 13.9). Its
finest octave's cells are a quarter of `cloudSizeMeters` (5 km), and steps run from under a hundred metres on a short ray
to about 800 m at the far end of a 45 km one. So `cloudNoiseAlongRay` holds a stretch of the ray a sixth of such a cell
long and mixes in a straight line between its two ends. A step past its far end moves it on by one read; a step further
than that (a stride, or steps longer than the stretch, as with small clouds) or back before it reads the noise at the
step itself. So a step never reads the noise twice, however small the clouds. The steps past 50 km make one read each at most.

Simulated over random rays with the march's strides and steps back, for clouds of 20 km: 0.19 reads a step over 2 km,
0.24 over 15 km, 0.63 over 45 km, and an error of 0.5 % of `COVERAGE_NOISE_SPREAD` at most (RMS). Clouds of 6 km read
0.42, 0.69 and 0.98. Reading on by one spacing whatever the step, the first version, made 1.4 to 1.6 reads a step where
the steps outgrew the spacing (clouds of 2 km), and mixed over several cells. The local coverage and its threshold still
count at each step.

Measured on an M4 at 2880 x 1800, interleaved with the old code: the march went from 20.7 to 12.6 ms in the weather
example and from 37.2 to 22.8 ms under cumulus, with about as many pixels changed as between two loads of the same code.
64 steps instead of 96 saved 1.7 ms of the frame more, but flattened the far clouds' tops and drew stripes
on their lit sides, so the steps stayed at 96.

### Clouds: cirrus

Cirrus used to be the clouds' noise folded about its mean on a flat sheet: thin lines like cracks, gone when the camera
came level with them. It has its own field now (`cirrusField`): soft patches, plus fibres read along the wind (a point of
the unit circle of longitudes, so they close around the globe) and across it (kilometres north, about 17 times finer),
bent north and south by two slow swirls. The squares of the two weights add up to 1, so the sum spreads as the other
types' noise and `coverage` holds.

The layer is stepped through (`marchCirrus`, 3 to 8 steps by the ray's length, one from 200 km above): the ice at one place fills a share of the
thickness, at a height that wanders, and trails 7 km behind as it falls, which draws the hooks. The two to nine noise
reads sit in one loop with one call: as three loops, which compilers inline, the software renderer lost its device while
compiling. The patches are read first: the swirls and fibres only where the patches come near enough to the threshold for them
to matter, and only down to the octave that shows. It is drawn at a third of the screen's width and height, not half: soft as it is, the
frames rebuilt together hide it. On an M4 at 1920x1080 the first version (8 even steps, all reads) cost 4.6 ms a frame more than the sheet. This
one, before the change below, cost 0.6 ms more on average (0.9 ms on the median). At that resolution the dither, then in a regular pattern, showed as a comb in slanted
rays, so it moves the samples by half a step, and rays over six times the thickness long keep no detail finer than two steps: near the horizon that is
usually the patches alone, without fibres.

### Clouds: the order of the layers

The nearest layer has to be drawn last. The passes used to be registered again in the new order when the camera
crossed between two layers, which rebuilt both node graphs and their pipelines: two frames of 333 to 460 ms and 220 to
275 ms at each crossing (RTX 3050 Ti, 1920x1080). Now they stay registered in one order, and each pass composes itself
with those before it (`composeCloudLayer`): it takes the light of the layers in front of it off the colour, and puts it
back over its own. Which are in front is a uniform.

### Clouds: the volume's steps

The steps spread over the ray, shorter near the camera: at a share u of the ray, the distance is
start + length (a u + (1 - a) u²), and a step there is length (a + 2 (1 - a) u) / steps. Each pixel offsets them by its
own share of a step, so their banding becomes a fine grain. That share is a hash of the pixel (`pixelStepShare`). It was interleaved
gradient noise, whose neighbours follow each other along straight lines: what is left of the newest frame in the rebuild (a tenth of it) drew
parallel lines 3.1 and 3.7 pixels apart at half resolution, 2 levels strong on thin clouds by an exposure of 1.5 (the default 10 hides most of it near white).
In a simulation of the rebuild the hash leaves lines a fifth as strong, for a grain a quarter stronger; 64 by 64 blue noise did no better, and the
R2 sequence kept lines as strong. The rain shafts, stepped by the same share, lost the comb along their lower edges too, and
the fade from the volume to the far layer, which compares the same share, looks the same from 7 km up. The share also moves each frame, and must not keep step with the
rays' eight offsets: at 0.618 a frame it moved by only 0.056 each time an offset came back, so the frames blended together never averaged out and left
a grid of dots one low-resolution pixel apart. It moves by 0.577 now, which is 0.618 over eight frames. A short ray (up or down through the layer) takes
fewer steps, about one per `VOLUME_SHORTEST_STEP_KILOMETERS`.

That `a` was a fixed 0.3, so the first steps grew with the ray: 20 m looking up or down through a layer, over 200 m level with it at
`'high'`. Inside a cloud, or in its mist, such a step takes one read for all the cloud around the camera, and where it passed 100 m the march
switched to quarters: thin straight lines and a band along the horizon, 13 of 255 across. `a` is now lowered so that the steps start
at 20 m at most (`VOLUME_NEAR_STEP_KILOMETERS`) and lengthen from there, with the far ones up to a sixth longer. With the clouds in the same place the lines are gone and the rest
of the view looks the same (seen at `'high'`; at `'low'` the third step already passes 100 m).

Level with the clouds a ray crosses tens of kilometres of the layer, so steps grow past half a kilometre and single ones drew
fur along the edges, and comb lines on the sides. Where a whole step lands in a cloud the march now goes back and walks
into it in quarters of a step (`VOLUME_CLOUD_STEP_PARTS`) until four in a row are empty, 48 quarters a ray at most. Whole steps and quarters read the same detail: with a
step's own, a whole one met clouds its quarters did not find, and went back to them until the ray ran out of steps. A ray ends a few of those later, as clouds are opaque, so 64 steps
look like 400 even ones. The history is clamped to the 3 by 3 pixels around, not to a cross, which had cut soft edges off.

### Clouds: a volume at every quality

`'high'` used to draw the height field alone and `'low'` a sheet, so a phone's clouds were cut-outs and a second layer at
`'high'` vanished as the camera reached it. The volume's cost follows pixels times steps, so the lower qualities draw it in 64 and
40 steps at a third of the width and height (a ninth of the pixels) instead of 96 at half. `'auto'` ends a slow volume by its range, a uniform, so nothing compiles again.

### Clouds: a resolution that follows the GPU

Measured on an Intel Iris Xe (a laptop's integrated GPU, our stand-in for a low-end device) at 1600 × 900, `'low'`, master at
9eaa39c: the clouds cost 9 to 14 ms a frame over 5 to 7 ms for the rest. The pass that marches them is 8.2 ms of it, 1.6 ms
without the volume; the rebuild at full resolution about 0.9 ms. Only the resolution moved the march much: 4.8 ms at a
quarter of the screen's width and height (from a third), 2.7 ms at a sixth. 24 volume steps instead of 40 saved 1 ms;
three cloud octaves instead of four, one sun step instead of three, and the shadows off saved nothing measurable.

So `'auto'` steps the resolution in small steps down to a sixth, measures for as long as the clouds show, and steps back up
when a window of frames is under 55 per second's time, retrying a step that proved slow after 20 windows, then 40, 80 and so on
(a window is 1.5 s at 60 per second, 1.8 s at 50), and judging a try on 30 frames. On the Iris Xe at 59 Hz a try of 0.42 from 1/3
ran at 35 ms a frame: frames held at the display's 17.8 ms look quick whatever the GPU has left, so a try is the only test. The rebuild needs more offsets as a ray covers more pixels: under 0.3 of the screen it
cycles 16 Halton (2, 3) offsets and keeps 1 - 1/18 of its history, about as many frames, with the march's start moving by
(8 + 0.618) / 16 of a step a frame, so each offset's return starts 0.618 further on. Giving the volume up shrinks its reach
(`CloudVolumeReach`) by the same share each second, from 200 km to 0.5 km over 4 s (a linear shrink left the clouds within
15 km, those that show, to the last 0.3 s), which brings the band where it fades into the far layer in from 140 km to the camera, rather than
switching it off between two frames; frames are not measured while it fades, as they still pay for most of the volume.
A window was judged by its median: on the Iris Xe at 59 Hz the clouds settled at 1/3 with a median of 17.9 ms while 29 % of
frames took over 30 ms. A 75th percentile was tried and hunted: at 60 Hz it is 16.7 or 33.3 ms, so a share of drops near a quarter flipped it at random.
A window is judged by its mean past the slowest twentieth (`typicalFrameTime`): slow from about a fifth of frames dropped,
quick under about a tenth, neither in between.
Simulated with a seeded share of frames dropped at every resolution (other work on the device), 600 windows: at 15% it never
moves, at 18–35% it descends once, climbs back and stays at its finest (`test/quality.test.ts`). That took a lone slow
window to step down only past 40 fps, quick windows to count only in a row, and a try back up that passes to remember its
step's slow frame time, which no longer steps down.
Without the volume, the far layer (the 2D fractal field) drawn up to the camera was another cloud field altogether: on master
1134f82, RTX, looking up 30°, it covered 85 % of the sky where the volume covered 29 % (76 % against 44 % at the horizon), at a
quarter to half the contrast, its darkest tenth 2.5 to 2.8 times too bright and warm where the volume's bases are grey-blue; from a
plane near the layer it was hidden (`layerNearFade`), and the shadows and the reflections switched with the reach. So, built only for
`'auto'` (a named quality never gives the volume up), within the volume's reach (`volumeLookKilometers`, kept when `'auto'` gives it up)
the near layer (`cloudNearLayer.ts`) reads the volume's own columns, as the shadow does, with no march. Its span starts where the volume
ends (the reach fades into it with no gap) and ends at the look's end, the layer's or the scene's. Its first version (a0082e2f) read three
cells at fixed shares of the span aimed at fixed heights; on the Iris Xe its low-resolution pass took 1.9 ms from the ground and 1.2 ms
inside the layer (the far layer 3.2 ms, the volume 3.4 ms at a sixth of the screen), but each tall cloud showed as two or three stacked
flat discs with blue lines between them (each read height draws its own cross-section), bases four times too bright and warm from just
below (the column's depth was scaled by the pixel's cover, so thin edges lit as thin cloud), and a plane's walls lit as heads. So now:
one envelope read where the span starts (the weather, the type, the coverage map, the clouds' noise; again each 20 km a level ray goes,
as the volume reads the weather again every 25 km), then up to ten cell reads that step from cloud to cloud. A read is inside a cloud where its cell's strength passes the least strength a cell needs to stand at that height
(`nearLayerRequiredStrength`: over its base, under its head); short of it, the ray steps as far as that margin lets a cell come nearer
(`nearLayerStepKilometers`: 1 per kilometre across the ground, the cells' mean gradient, half that up while climbing, the head's own
growth coming down, times 1.2 (more skipped the cells' thin parts from above, as slices); never more than 0.45 of the tallest
cells' height down at once, which a steep ray from above needs). The reads start where the ray rises over the highest base (a cell's edge: from the layer's bottom the steps overshoot the thin bases,
whose need falls fast, and the cover from below fell to 23 % at 60° on the CPU) or comes down to the tallest head and stop where it leaves
them, with the ground curving away under the ray (d² / 2R), so a level ray inside the layer reads out to where it rises through the heads; where they meet nothing, the ray stays clear up to the far layer's usual start. The second version (f93d9f70) averaged the rest of the band instead, as the shadow averages
clouds: on the Iris Xe 1.5 ms from the ground and 1.0 ms inside, no flicker, and cover that matched the volume's (29 against 28 % looking
up), but only because that average drew one smooth pale band with a hard top edge, a white wall across the view from under or inside the
layer and a flat sheet over the horizon from the ground. Handing the rest to the far layer (`findLayer`) from the last read instead
(01ea2892) drew that layer's own sheet up to the camera: 71 % cover looking up against the volume's 29 %, 99.5 % inside the layer against
7 %, seams around each near cloud, and 3.8 ms on the Iris Xe (its march through the thickness near the camera). Because each read's place follows the cells rather than a height, neighbouring pixels read neighbouring
places and a cloud's outline is one shape. The hit is placed where the margin crosses zero between the last two reads. Its light comes
from the column above it (a head seen from above, the whole column), not scaled by the cover, which sets only the opacity; its surface
faces from how high up its column the ray meets it: a base down, a side towards the camera and halfway to the sun, a head up; a side is
lit as a top by the square root of that height, a head seen from above in full however thin (lit by its depth, thin heads from 8 km were
dark blue). Its opacity is its cell's edge across the ground, so its inside is solid however near its surface the read falls (by the
margin alone, cores showed the ground), and its light is read at the cell where the ray crossed in, between the reads, so it does not jump
where the read that met it changes. A normal from the strength's slope (between reads and one more read towards the sun) made hard light and dark patches on
the bases that flickered on 0.5 % of the pixels (the volume: 0.08 %): it changes from pixel to pixel with where the reads fall. 4cdedc0f, with
four reads, cost 1.6 ms looking up and 1.1 ms inside on the Iris Xe at 'low' (the volume at half that resolution 3.3 and 2.3 ms), flickered
on 0.01 % of the pixels, but ran out of reads on level rays: inside the layer 0.9 % cover against 6.9 %. 973234b3, with eight reads, cost
the same (1.6 and 1.1 ms; 1.2 ms level inside), flickered on 0.04 % (the volume 0.07 %) and brought most of the clouds back (7.2 % inside
against 6.9 %, 24 % at 2.9 km against 44 %), but lit them flat: the deviation of the light at 3.7 km .003 against the volume's .169, the darkest
tenth at 8 km .257 against .032, warm off-white where the volume's shaded sides are bluish. So now each hit reads the cells twice towards
the sun (0.3 and 0.9 km) and takes the sun's light on its top and sides through how deep that way runs inside the cloud (`sunShadeAt`, 4 per
kilometre inside): a head's far side and the shaded flanks keep the sky's light alone. A base lit from below keeps the volume's base light
unshaded: shading it as well made the bases from the ground too dark and blue (darkest tenth .018 against .030). One more read where the
margins cross places the hit and its cell (`crossInto`). Ten reads at most. 4e80f90b, with these and each step at least 0.15 of the way
read, cost about 0.2 ms more on the Iris Xe; from planes the deviation of the light was .124, .058 and .099 against the volume's .132, .170
and .151, the darkest tenth .030, .150 and .059 against .033, .037 and .031, the shaded sides bluish. The least step broke the clouds into
floating plates and flickered on 0.35 % of the pixels looking up in wind (0.30 % at 0.05); without it, 0.07 % as the volume, the clouds
from the ground and from 8 km whole, and the cover about the same (25 % up 30°, 25 % at 2.9 km, 32 % at 8 km), so it is gone. A steep ray
leaves the clouds after a few reads, a level one uses them all; a hit costs three more texture reads, two when the first read meets the cloud (no crossing read). A hit under half opaque lets the far
layer draw behind it where that finds a cloud, so a faint rim does not hide it. On the CPU over the real cells
(`test/nearLayer.test.ts`, a cumulus field's cells without billows, against a 50 m march through the whole chord, up to 100 km): from
below 99, 99 and 97 % of the cover at 60°, 30° and 10° (the fixed reads: 94, 89, 78; four steps: 98, 97, 84; eight: 99, 99, 96), from
above 93, 93 and 94 % (92, 87, 74; 93, 84, 70; 93, 93, 87); from the ground at 2° and 5°, 93 and 94 % (four steps: 73, 75; eight: 87, 89),
from above at 3° 58 % (29; 47), inside the layer level, rising and falling at 3°, 87, 93 and 95 % (63, 69, 77; 81, 87, 90), level near the
heads 66 % (eight: 59). Over views 20° tall, the pixels inside an outline the reads leave clear are under 0.5 % of those they find cloudy from
the ground and inside the layer, 3.9 % from above at 12°, where the steps reach far heads;
in a prototype of the fixed reads over similar views they were 3 % inside the layer and 9 % from above at 12°. It hands over to the
far layer across the volume's own fade band, so far away nothing changes. The other qualities' shader is unchanged.
Left open: the last GPU measures are 4e80f90b's; the unshaded bases, the envelope read again, the band's curvature and the far layer
behind faint rims are not measured on a GPU. The tall clouds at 2.9 km still show as stacked plates and
the big cloud overhead has a seam between two discs, also without the least step and with the crossing read; large tops from planes are
still flat white. Billows, the detail noise and the
light through a cell are left out; a cloud a step goes past is lost, and level rays are clear between the last read (about 10 to 25 km out) and the far layer at 140 km
(70 % of the 200 km look), so from a plane the cover is lower than the volume's (25 % against 44 % at 2.9 km); at a read just past
the volume's end the whole column is counted, also the part the volume drew. `createTransmittanceAlongRay` still follows the volume's
reach, so an effect that reads it sees no clouds while `'auto'` draws without the volume: its march would cost every pixel of the effect
on the slow GPUs that gave the volume up.
Where lowering the resolution gained nothing (a display capped at 30 per second), the clouds climb back a step a window and
do not step down again at that frame time until a window is quick. Leaving a resolution as too slow, or a try of it that proves
slow, delays the next try of it, so a scene that costs more one way than the other does not switch back and forth.

### Clouds: the volume's shape

The clouds' density at a point of the noise, at a height in the layer, before erosion (Schneider 2015, 2017): the
layer's own clouds set how much of the sky is covered here and how high the clouds may rise.

Heaped clouds (stratocumulus up) are single clouds modelled by their depth, after Nubis Cubed (Schneider 2023). A third
texture, the cells (64³, a 12 km tile), holds spheres of many radii in two sizes, bent out of round, each point the
depth inside its nearest one. Read where the point's column meets the base, it says which columns hold a cloud and how
far inside they are. The layer cuts the spheres anywhere, so its clouds differ in size and stand apart. The values are
spread evenly over 0 to 1, so a threshold at 1 - cover leaves that cover. A cell stands tall in its core and
short at its edge, so small clouds stay low, and its base is nearly flat. The density is the depth under the nearest
of flank, head and base, 1 at 150 m: billows of the shape noise (4.3 km tile, lumps of about 1 km down to 60 m) push that
surface in and out, four times more at the head than at the base, and the detail noise frays it. The type shapes the
cells: stratocumulus' edges stand at 70 % of the core's height, cumulus' at 15 %. The column is read three quarters of
the way down, so the sides bulge and lean. In a cumulus field's core the columns cover 38 %, rising to 70 % as the
local cover goes from 0.6 to 1.

Before, the cells were the shape noise's own at two scales, and billows of 375 m carved up to nine tenths of the density
away: clouds came out as clusters of small lumps, with creases dark all over and no side in the sun or the shade.

Their light: the three steps towards the sun reach 2.5 km, so they cross a whole cloud. For heaped clouds nothing is
added past them (the mean density of the field above greyed the sunlit sides), they run on to an optical depth of 24
instead of 4 (stopping early let the light through to the far side), and the sum is held under 30, as light diffuses
around a thick cloud. Each pixel reads its own point of each step: at the same point, the steps' ends drew hard edges in
the shade. The skylight is dimmed by the way out of the cloud, not by the column above. The Moon and the ground's light still use the mean
density over the field, measured on the real noise (300,000 points): 0.17 at a cumulus cover of 0.38, 0.45 at 0.7, 0.38 at a stratocumulus
cover of 0.6, 0.67 at a full one. Placed storms keep their own light.

What it costs and leaves open: a heaped step reads two textures instead of three. The far layer
still draws a cumulus field's core in full, so its cover differs across the fade band at 140 to 200 km. `cloudPowderMean` and
the near/far reflectance seam were measured on the old shape and not again.

Stratus flattens it all: one sheet from a soft base, its profile narrowing only near its top, and the shape noise
pressed towards its high values, so the layer fills in as a sheet with soft swells.

### Clouds: the plugin

A global cloud layer, as a plugin: install it with `earth.addPlugin(clouds)` or
`<Clouds>` from `@earthkit/clouds/react`. It needs no input: the coverage is fractal noise on the globe, seeded,
drifting with the wind.

The clouds are a layer over the whole Earth from `altitudeMeters` up, `thicknessMeters` deep, drawn in the render
pipeline's `radiance` stage and hidden by any terrain in front. Where the thickness does not show, each pixel reads
a sheet at mid-height (its top seen from above, its base from below); at a slant it steps through the thickness,
and dense clouds stand up from the layer. Under `<Atmosphere>` they are lit by its sun and sky at their own height (so they redden at
sunset), bright on top and grey underneath as thick cloud is, with a silver lining against the sun, and hazed by
the air between them and the camera. Without one they are drawn white, as on a map.

Without a volume (a flat sheet) they fade out as the camera comes within about a kilometre of the layer and are hidden
inside it. They fade on the way to the flat map. Changing the settings (`setSettings`) updates uniforms only.

### Tile parsing: a budget per frame

3DTilesRenderer starts up to five parse jobs in one animation frame. Past the source's last level a job cuts a child out of its
parent's mesh on the main thread (2 ms for 2,000 triangles, 9 ms for 8,000 on a server CPU), so turning the camera in the
weather example dropped frames (55 over 34 ms in a flight on an M4, none with a shader built). `FrameBudgetQueue` starts
no more once 4 ms have passed (12 ms until the first view has loaded). Clipping only the triangles of the child's
quadrant saved a third at 8,000 triangles and nothing at 2,000: not kept.

That alone changed nothing measurable: the imagery overlays also split a loaded tile in four for their detail (about 6 ms),
after the job's first `await`, where the queue does not see it. Once the first view has loaded `TileSplitQueue` keeps those
for the next frames, 4 ms each and one tile at least; the tile is drawn whole meanwhile.

### Tile splitting: cutting only what a split crosses

A CPU profile on an M4 (dev build, panning the weather example) put 3DTilesRenderer's `GeometryClipper` at 11.2 ms a frame
under `TileSplitQueue.run` (1.4 ms in the terrain example): one split always runs, and one alone was over the 4 ms budget.
For each of the four children it ran every triangle through its general clip: three split callbacks per triangle and split,
three small arrays per cut, a string hash per vertex, every value pushed to a plain array. `splitTileForImagery` is a copy
of its `expandVirtualChildren` (0.5.4) with `TileSplitClipper` in place of the clipper:

- Each vertex's split values are taken once per tile for the four children, with the callback's arithmetic in its order.
- A triangle on one side of every split is copied (its vertices shared) or dropped; only those a split crosses are cut, with
  upstream's own `splitTriangle`. A triangle a split crosses is dropped at once when a later split leaves all of it more than
  1 mm on the far side, where upstream cuts it and drops the pieces.
- Cut vertices are merged by upstream's rule (every attribute rounded to 1e-5), keyed by integers instead of a string.
- The material clone upstream's `constructMesh` made per child, and threw away, is gone (each about 30 µs for a node
  material); the child's own clone stays.

The children are the same to the last bit: indices, every attribute, bounding volumes, errors (`tileSplitClipper.test.ts`, on
grids and on the playground's quantized-mesh tiles with skirts, and along splits through vertices). Upstream's private keys
on split tiles are module symbols, read once off a one-triangle tile it splits (`findSplitKeys`); unless that tile and its children hold exactly those, upstream splits. A split that throws part way puts the tile back as it was (its hash and raised error) and frees the children it made, so the tile is drawn whole.

Medians of one split in Node on the cloud VM (noisy: rounds vary by a third), upstream then ours: a 32 × 32 grid 10.0 to 12.7 ms
and 1.2 to 2.3 ms, 64 × 64 (a raster DEM tile's size) 35 to 42 ms and 3.2 to 4.5 ms, a quantized-mesh fixture tile of 2,304
triangles 10.5 to 16.7 ms and 1.4 to 2.6 ms: 5 to 11 times faster. What is left: about 60% clipping, a fifth the children's
regions (upstream's `getMeshesCartographicRange`, one ellipsoid conversion per vertex: caching it per source vertex saved
nothing, each vertex being in one child), the rest cloning and bounds. Not measured in a browser yet.

The children past the source's last level (`quantized_tile_split`, see Tile parsing) come from upstream's
`QuantizedMeshClipper.clipToQuadrant`, on the same `GeometryClipper`. `clipTileSplitsQuickly` runs that branch of
`QuantizedMeshPlugin.parseToMesh` (0.5.4) with `QuantizedTileClipper`: its cap is clipped as above (uv split values once per
vertex), and its skirt, which upstream dedupes by a string `hashVertex` of eight numbers built through spreads (two thirds
of the time once the cap was fast), by the same eight rounded integers. At install the plugin's own branch and the port each split a
probe tile once: the plugin is wrapped only when its branch writes its private `TILE_SPLIT_SOURCE_SCENE` symbol alone (found
by description), sets the region and expands the tile as 0.5.4 does, and both meshes match, so another version stays upstream's. Same mesh to the last bit, -0 included
(`quantizedTileClipper.test.ts`: three fixture tiles of 2,304 triangles, four quadrants, with and without skirts and
bottoms, three levels of splits of splits, and through the plugin against its own `parseToMesh`). Medians per child in Node
on the cloud VM: upstream 2.9 to 3.1 ms, ours 0.7 to 0.9 ms (3.2 to 4.1 times) without a bottom, 3.8 to 4.9 and 0.7 to 1.2 ms
(4.1 to 5.3 times) with one; the cap's clip alone made it 1.5 to 1.6 ms. Not measured in a browser yet.

### Tile splitting: in a worker

A production CPU profile on an M4 Mac mini still put `splitTileForImagery` at 1.5 to 2 ms a frame and about 4.3 MB of garbage
a frame while panning the weather example fast. In Node on the cloud VM (medians of 150 splits, sync then worker path, fresh
process per mode, three rounds), a split's main thread was: a 32 × 32 grid with a sphere 2.7 to 3.2 ms then 0.82 to 0.92 ms,
a 64 × 64 grid with a region (a raster DEM tile) 6.7 to 8.1 ms then 0.58 to 0.71 ms, a quantized-mesh fixture tile of 2,304
triangles 3.0 to 3.6 ms then 0.46 to 0.61 ms; its garbage 1.3 to 3.8 MiB then 77 to 200 KiB. About 70% of the split was the
clip and a fifth the regions; cloning the scene, the material clones and the tile's bookkeeping were under 0.1 ms.

Upstream's `expandVirtualChildren` needs nothing synchronously: our override already queued the split (`TileSplitQueue`) and
the tile was drawn whole meanwhile, so the children may land a frame or more later without a new kind of popping. Once
`deferSplits` (the first view has loaded) `ImagerySplitter` plans the split on the main thread (the clone, `_getSplitVectors`),
posts copies of every attribute of every mesh (each interleaved buffer once: a cut vertex is merged by all of them, the layer
UVs included) with its world matrix and the planes, all transferred, and the worker (`tileSplitWorker.ts`, the protocol in
`tileSplitTasks.ts`, which allocates nothing of its own) runs the same `TileSplitClipper` and upstream's `getMeshesCartographicRange` on an
`Ellipsoid` rebuilt from the surface's radii. The main thread then builds the children as `clipObject` does, from the
transferred arrays, with the bounding boxes the region's reading left. Bounding spheres (tiles without a region) stay on the
main thread. Before the first view has loaded, and where no worker starts, tiles split on the main thread as before.

When the answer lands the split is checked against the tile as it is now: the same geometries, index and every attribute
sent, in order (their values' holder and version: terrain edits write in place, upstream's `_updateLayers` sets layer UVs
anew; a packed layer UV is compared by its buffer, whose views the plugin remakes), the same split hash, centre and directions (`planHolds`), and the tile not
split nor unloaded since; otherwise it is planned again. So the children are the ones a split at that moment would make,
the same to the last bit (`tileSplitWorker.test.ts`: grids, quantized-mesh tiles with skirts, packed layer UVs, interleaved,
normalized and non-indexed meshes, against `splitTileForImagery`). The worker holds two splits at once, so it never idles
and an unloaded tile costs at most one wasted clip; `splitsPending` (and `tilesParsing`, and `Terrain.loading`, so `idle`)
count the splits in the worker. `createTileSplitWorker` (on `Terrain`, `<Terrain>` and `ImageOverlayPlugin`) starts an
app's own worker, or null splits on the main thread. The
worker's own time per split was 1.2 to 3.8 ms. Not measured in a browser yet.

### Terrain rays: a triangle hierarchy per tile

A production CPU profile on an M4 put `raycastTerrainTiles`' triangle loop first among our own costs while dragging the map:
0.82 ms a frame in the weather example, 0.23 to 0.26 ms in city, earth and globe. Counted per caller in the playground
(`?fixtures`, a stack per cast): dragging casts one ray, the view's centre, from `ScaleControl` (`getGroundResolutionMetersPerPixel`
→ `getView` → `MapViewPlacement.readGlobeView`), at most ten times a second since the scale bar's throttle; hover, an idle
view and the controllers cast none (`GlobeController` reads heights from the tile sampler, `PointerCameraController` casts
once per press). Repeats of one ray are already kept by `CameraRays.raycastTerrain`, so nothing was redundant to remove:
the cost was each cast. In weather one cast met about 11 meshes past their bounding spheres, 25,000 triangles, every one tested.

`triangleHierarchy.ts` builds a bounding volume hierarchy per geometry, in the mesh's own space (so skirts, split children,
exaggerated copies and any affine matrix are handled alike): triangles sorted along a Morton curve through their centroids
(one scale for the three axes, else a heightfield splits by height first and its boxes are as wide as the tile; a radix sort),
each node split where the curve's highest differing bit flips, leaves of up to 8 triangles, float32 boxes grown by a few float32
steps at the mesh's largest coordinate. A ray walks it nearest child first with a fixed stack and skips a node that starts past
the nearest hit so far, and tests each triangle with the same watertight code as before. The hit is the same to the last bit:
the same triangle (at equal distances the first in the index, as the loop in index order kept), draw range, sides, near and far
(`raycastTerrainHierarchy.test.ts` compares distance and point bit for bit with the full loop over 30,000 random rays on skirted
grids, three fixture quantized-mesh tiles, a raster DEM grid, a draw range, an exaggeration and after an edit). A geometry gets
one on its second cast at the same positions and index (`BufferAttribute.version`, so terrain edits rebuild it): a tile met
once, or edited before every cast, never pays for a build. About 17 bytes a triangle, kept in a `WeakMap` with the geometry.

Medians per cast in Node on the cloud VM (noisy, three runs), every triangle then the hierarchy: 960 triangles 23 to 36 µs and
3.7 to 5.8 µs, 4,992 triangles 105 to 195 µs and 2.6 to 4.8 µs, a 2,304-triangle fixture tile 40 to 63 µs and 2.0 to 3.4 µs, 120
triangles 2.8 to 5.5 µs and 1.9 to 2.6 µs (64 and fewer keep the loop). A build: 0.19 to 0.20 ms for 960 triangles, 0.19 to 0.38 ms
for 2,304, 0.56 to 0.94 ms for 4,992, so four to eight full casts; quickselect median splits made trees as good but took 3 to 4 ms
for 5k. While dragging the fixture weather map the playground built one or two a cast, for tiles and splits that had just loaded.
Not measured in a browser with a GPU: SwiftShader shares the VM's cores, and its timings of the same drag varied threefold.

### Frame cost: where it goes, and what the scene pass leaves behind

Measured on a Mac mini (M4, Chrome, 2880×1800) with the Metal tools: fragment work is nearly the whole frame, vertex work
under 0.7 ms, JavaScript no bottleneck. So a saving counts when it is per pixel.

- **Sun and Moon disks, refraction.** They show only where the depth buffer is empty, so the sky's branch of
  `AerialPerspectiveNode` computes them: the ground's pixels no longer pay for them. The disks' edges are widened by the
  pixel's angle from the camera, not by `fwidth`: a derivative must not sit in a branch.
- **Multisampled colour.** three stores the scene pass's samples after resolving them, though nothing reads them:
  32 bytes per pixel with 4 samples of half floats. `discardMultisampledColor` drops them (WebGPU), so a tile-based GPU
  never writes them and may keep them in tile memory alone. A material that reads the picture under it (`viewportTexture`,
  `transmission`) copies the target in the middle of the pass, which then resumes from the stored samples: the first such
  copy turns storing back on for that scene pass.
- **Program cache keys.** three hashes a material's whole node graph for each new material to find its program. Terrain tiles
  share their nodes, so `terrainMaterialSlots.ts` keeps the key per set of nodes: 0.4 ms down to 0.02 ms per tile under a sea.
- **Tried and dropped: the terrain hidden under the wave mesh.** Drawing the mesh first, for the depth test to skip the terrain,
  and ending the terrain's shader where it discards (WGSL runs a discarded fragment to the end) saved nothing measurable on
  the M4, and the extra branch may have cost 0.2 ms.

### Automatic render scale

`EarthRenderPipeline`'s `resolutionScale` sizes the scene pass (`PassNode.setResolutionScale`), FXAA's input (the composite's
8-bit `rtt`) and the translucent pass alike, so the composite reads scene colour and depth texel for texel (the sky or ground
decision per pixel is unchanged, only coarser) and FXAA, sampling its input by UV with its input's texel size, scales the
picture up to the canvas. Without FXAA (`antialiasing: 'none'`, or no atmosphere) the output samples the smaller scene colour
bilinearly and its depth nearest. Targets that passes before FXAA size from the canvas at full resolution (`rtt(color)`:
`Bloom`'s and `LensDroplets`' copies of the stage, read by UV) follow the scale too, else the composite would draw at full size
into them; FXAA's input is then the scaled target, also when a pass hands FXAA a texture of its own. A target at a scale of its
own (the clouds' `rtt`s, their temporal history) keeps it, set from the canvas. A new scale is set on those nodes, which resize
their targets on their next draw: no node graph changes, so no shader compiles. Sizes in pixels follow the target drawn into
(`screenSize`): the stars' and the Moon's edge, the lightning bolt's least width. What should look the same at any scale reads
the canvas: the pivot marker's size, the grass blades' least width, the labels and lines in CSS pixels. The scene pass is drawn
at its own scale times this one, and gets its own back on `detach` and when it is replaced. A target whose pass changed its
scale since keeps the pass's. `'resolutionscalechange'` (also once on `attachInputs` at a scale other than 1) tells an app with
its own pass when to set it.

`'auto'` (`AdaptiveResolutionScale`) follows the clouds' `AdaptiveCloudQuality`, simplified: it measures only frames the frame
before asked for (`earth.frameIntervalSeconds`, NaN after a frame that asked for none, so a pause between two drags is no
frame time), none longer than a second, none before the first view loaded or while shaders compile in the background or a new
composite compiles (it then draws twice). A window of 60 frames is judged by the mean past its slowest twentieth: slow over
1/50 s (two windows in a row, or one over 1/40 s) steps down 1 → 0.85 → 0.7 → 0.6; quick (at most 1.1 times the display's
refresh, the shortest tenth-fastest interval seen, and not under 1/60 s) for two windows tries one step finer, judged on 30
frames; a failed try waits 20 windows, then twice as long each time (up to 640). A scale a try reached is averaged over 5
windows: past 1.05 times the refresh (or 1/60 s, if longer), about 55 frames per second as each window leaves its slowest
frames out, it steps back as a failed try, and a step down from it just past the slow line counts as one too; after 20
windows in a row that are not slow it counts as settled. Before this, on the Mac mini (Earth at Retina), a try of full resolution measured
18.7 ms and was kept under the 1/50 s slow line, holding 54 frames per second instead of 0.85's 60. A scale reached by a
descent, or settled, is still judged only by the slow line, so a scene at full resolution at 54 frames per second is never
compared with 0.85. A descent whose lowest step is not 15 % quicker than where it started is not the GPU's: it goes back
there, and frames as slow do not step down again until three windows are clearly quicker. That is how a 30 Hz display or a busy main thread keeps full resolution, after one descent.
Frame times step by the refresh, so a quick window cannot tell how much the GPU has left: the tries are the only way to know.

Not measured yet: the picture at 0.7 and 0.6 (text in imagery, the limb against the sky) and the gain on an Iris Xe or a phone.
Default 1, as `'auto'` changes the picture on a machine that only seems slow, until those are checked.

### Fading tiles without a compile

Fading swaps a tile's `outputNode` (`FEATURE_FADE`), so it is a second shader and pipeline. Tiles compile in the background
only until the first is drawn, so the first fade compiled in the frame of the swap, on terrain and tilesets alike.
`FadeWarmUps` keeps one zero-scale stand-in per fading shader beside the tiles, made once the tiles' own shader has been drawn
(the first picture does not wait for two), one per frame. They stay and are drawn every frame: a change of lights or of
render target compiles them again, and three keeps their node build. A material that differs from four others only in its nodes (made per tile by an app) gets none: its shader usually comes out the same. Nor does a textured tile material an app gave nodes to: the stand-in outlives the tile, and an `Fn` may sample the tile's texture where no traversal sees it. Until all are ready, every tile swaps without a fade: a fine
tile fading in over a coarse one that went at once would leave holes. three still generates a shader's code on the main thread, in the frame that first draws the stand-in.
Measured on an M4 at 60 Hz with the fixture tiles (12 loads each way): blocking tile pipelines in a tileset's first swap, 1 or 2 before
and none after. `requestAnimationFrame` intervals stayed at 17.8 ms or less both ways: the stall was too short to see there.

### 3D Tiles: the tileset layer

`Tileset` (`src/core/Tileset.ts`, its parts in `src/core/tileset`) is 3DTilesRenderer with its own cache and plugins, one
renderer per tileset. What real tiles needed on `WebGPURenderer` (checked with photogrammetry, `b3dm`, `i3dm` and `pnts`
samples and an SPZ capture of 287,000 splats, on SwiftShader: correctness only, never frame times):

- **Materials.** Classic materials become node materials as a tile loads, so three does not convert them on every render
  object, and shaders are grouped by kind to compile in the background. Lit tiles take the atmosphere's light. Unlit ones
  (photogrammetry, points, splats) have the light of their capture baked in: they are drawn as a surface facing up would
  send it back under this sun (`tilesetIllumination.ts`), so they darken at night with the terrain.
- **Placement.** Everything stays in ECEF at 64 bits. On the flat map each tile moves whole, turned and scaled as an
  `Anchor` at its centre, rather than bent per vertex as terrain is: buildings stay straight, and raycasts test the matrices
  drawn. The seams between neighbours are a tile's own curvature (2 cm over 1 km). A tile over 500 km wide is not drawn there.
- **Points.** WebGPU draws points one pixel wide, so a cloud is instanced quads; raycasts still test the points.
- **Splats.** three's `GaussianSplat`, with SPZ decoded in a worker. They blend and write no depth, so a second depth-only
  draw follows them, which the haze and the clouds read. Each tile sorts its own splats; tiles are ordered by their spheres.
  On an M4 (2880×1800, 287,000 splats at 120 m) they cost 17 ms a frame, for 2.8 million fragments: hundreds of layers per
  pixel, blended in order, four times each under MSAA (12.9 ms less without it). So the depth draw discards no fragment
  (`splatDepth.ts`: outlines cut to the depth's coverage, 3.5 ms less), and splats of under 2 % coverage are thinned out by
  chance and drawn at 2 % (`splatColor.ts`: a quarter fewer fragments). Both together: 21.9 to 12.4 ms for the whole frame. At 10 %, half were gone, but masts and wires broke up.
- **Ground.** One raycast per query, kept until tiles change, and none for a camera above the highest top when the caller
  gives its height (`EarthTilesets.sampleElevation`, `belowMeters`). three's raycast of splats tests every one (13 ms for
  287,000), so `splatRaycast.ts` walks a coarse grid of them instead, made at the first ray.
  Draped shapes and styles stay on the terrain: the tiles have no imagery to paint into.
