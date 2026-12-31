# @earthkit/globe

## 0.1.0-beta.10

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.9

### Minor Changes

- The atmosphere's full-screen composite is cheaper, with the same picture: its shader is 40% smaller (232 KB of WGSL down to 140 KB, 81 texture reads down to 47, 175 exponentials down to 50) and about a third faster on the CPU rasteriser. The geometry and what the scene draws over the sky share one aerial-perspective and fog lookup, the Moon's light in the haze reuses the sun's transmittance, the scene's colour is read once, and the height fog takes each exponential once. With `aerialPerspectiveVolume` on, the composite no longer also runs the volume's fill for every pixel. New types: `SkyRadianceToPoint`, what `AtmosphereModel.getSkyRadianceToPoint` returns, with `radianceFromLight` for a second light, and `AerialPerspectiveHaze`. ([#517](https://github.com/Romainlg29/earthkit/pull/517))

  Breaking for a subclass of `AerialPerspectiveNode`: `AerialPerspectivePixel` gained the required fields `color` (the scene's colour) and `haze`, and an override of `shadeGeometry` or `overSky` must now fill `pixel.haze` instead of assigning the pixel's luminance; the new `hazeLight` applies the haze to the colour once. An override that still assigns the luminance itself and leaves `pixel.haze` untouched gets no haze applied after it: its result is drawn as it is.

- The atmosphere's night sky takes a plugin's stars: set a `StarField` as `atmosphere.context.nightSky.starField` and the sky draws it in place of the procedural stars or the star map, dimmed by the air, faded by day and scaled by `starIntensity`. A render pipeline builds the sky's shader again when it changes (`nightSkyRevision` in `atmosphere.store`). `SUN_APPARENT_MAGNITUDE` is exported for the stars' brightness. ([#510](https://github.com/Romainlg29/earthkit/pull/510))
- `EarthViewControls` (`<EarthControls>`) asks for a frame on pointer, wheel, touch and key input, so a map under `<Canvas frameloop="demand">` follows the user and draws nothing while it stands still. ([#517](https://github.com/Romainlg29/earthkit/pull/517))
- The night sky takes a plugin's Moon: `NightSky.moonEphemeris` places the Moon in place of the built-in ephemeris, and `NightSky.moonSurface` gives its reflectance (`MoonSurface`, with `MoonSurfaceInputs`) in place of the plain Lommel-Seeliger sphere; `MOON_LOMMEL_SEELIGER_ALBEDO` is exported. A change to either, or to the star field, bumps `NightSky.revision` (`nightSkyRevision` in `atmosphere.store`) and rebuilds the sky's shader in the background. ([#513](https://github.com/Romainlg29/earthkit/pull/513))
- `resolutionScale` on `<RenderPipeline>` and `EarthRenderPipeline`: draw the 3D scene and its composite at a share of the canvas's width and height, FXAA scaling the picture up. `'auto'` lowers it (0.85, 0.7, then 0.6, `AUTO_RESOLUTION_SCALES`) while frames are slower than 50 per second, and raises it again once they are quick; a 30 Hz display or a busy main thread keeps full resolution. `currentResolutionScale` reads the scale drawn now, `EarthRenderPipeline` dispatches `'resolutionscalechange'` when it changes (for a scene pass of your own under `attachInputs`), and `earth.frameIntervalSeconds` gives the time of a frame the one before asked for. Targets that passes before FXAA make with `rtt(color)` (`<Bloom>`'s, the lens droplets') follow the scale; one made with a `resolutionScale` of its own keeps it. Without FXAA (`antialiasing: 'none'`, or no atmosphere) the output samples the smaller scene bilinearly. The scene pass is drawn at its own scale times this one, and gets its own back on `detach` and `dispose`; under `attachInputs`, the event also fires on attach at a scale other than 1. Default 1. ([#517](https://github.com/Romainlg29/earthkit/pull/517))
- `tileset.sampleElevationErrorMeters(longitudeRadians, latitudeRadians)` reads the geometric error in metres of the tile that supplied the height. Reading both at the same position costs at most one raycast in either order. ([#508](https://github.com/Romainlg29/earthkit/pull/508))
- `tileset.sampleElevation(longitudeRadians, latitudeRadians)` reads the highest active surface in metres above the WGS84 ellipsoid, even without an `Earth` or with `ground` off. ([#506](https://github.com/Romainlg29/earthkit/pull/506))

### Patch Changes

- The atmosphere lights surfaces with less work per pixel: the sunlight, moonlight and skylight at each point (the air's transmittance and the sky's irradiance) are now looked up once per vertex instead of once per pixel, and only the tilt of the sky by the surface's normal stays per pixel. The terrain's fragment shader loses its six transmittance and irradiance lookups and about a quarter of its code; lit surfaces look the same within a few 1/255. A mesh lit by `AtmosphereLight` with triangles tens of kilometres across now gets that light interpolated between its corners: subdivide it. It takes two of a shader's interpolants (15 on WebGL 2, 16 on WebGPU); the moonlight stays per pixel, skipped while it is off. A material whose own varyings leave fewer than two free can be lit per pixel as before with `lightWithAtmospherePerPixel(material)` (`@earthkit/globe/nodes`). New on `AtmosphereContext`: `getIlluminanceFacingUp` and `getSkyIlluminanceOnNormal`, the two halves of `getSunAndSkyIlluminance`, and `getMoonIlluminance`. ([#517](https://github.com/Romainlg29/earthkit/pull/517))
- The atmosphere's sky layer map (the clouds that glossy surfaces mirror) is drawn only in frames that draw something reflecting it, and the sun shadow map is drawn again once the camera has moved a sixteenth of a cascade's half width, not each texel: panning a cloudy view with nothing glossy in it no longer redraws either map on most frames. `SkyLayerMap.update` now prepares the draw; the map is drawn from within the render, before the first object that reads it. ([#512](https://github.com/Romainlg29/earthkit/pull/512))
- `resolutionScale: 'auto'` keeps a finer scale it tried only while it holds about 55 frames per second over five seconds: it no longer goes back to full resolution at 54 frames per second when the scale below held 60. ([#525](https://github.com/Romainlg29/earthkit/pull/525))
- 3D buildings take far less memory on the page: their vertices are let go once the GPU holds them, instead of staying in both places. ([#541](https://github.com/Romainlg29/earthkit/pull/541))
- Fill outlines and plain solid lines are built faster and with fewer vertices. The first corner of a translucent outline is no longer drawn twice. ([#528](https://github.com/Romainlg29/earthkit/pull/528))
- Terrain tiles and 3D Tiles no longer stutter the first time they swap level of detail: the shader they fade with compiles in the background once the first tiles are on screen, instead of in the frame of the swap. Until it is ready, and after a change of terrain shading or imagery layer count compiles it again, tiles swap without a fade. `load` and `idle` do not wait for it. A textured tileset whose `material` callback adds nodes still compiles its fading shader in the first swap. ([#505](https://github.com/Romainlg29/earthkit/pull/505))
- Fills of GeoJSON and `ShapeTable` sources are tessellated from flat arrays, without an object per point: tiles build faster and leave less for the garbage collector. ([#529](https://github.com/Romainlg29/earthkit/pull/529))
- Plain lines, patterned fills, and moved or sorted shapes of a large GeoJSON source build faster: a tile draws them from flat arrays instead of an object per point. ([#533](https://github.com/Romainlg29/earthkit/pull/533))
- GeoJSON objects given to a `geojson` source draw sooner and take less memory in the vector worker from 1,000 features
  with up to 16 properties each on average: the worker turns them into a `ShapeTable`, as it does a URL's data. Positions
  in query results are then within 1 cm (the source's `precision: 'full'` keeps every digit), `properties` keys follow the
  order the features first name them, and values are those JSON holds: a `Date` becomes its text. `source.data` stays the
  objects the app passed. ([#532](https://github.com/Romainlg29/earthkit/pull/532))
- A `geojson` source given a URL keeps its data in the vector worker as a `ShapeTable`, which takes much less memory, with
  no change in apps. Features with dozens of properties each take longer to load, in the worker. Positions are within
  1 cm; the new `precision: 'full'` option keeps every digit. In query results and cluster leaves, `properties` keys
  follow the order the file's features first name them, and at low zooms, polygons simplified to no area are left out.
  Data a table cannot hold stays GeoJSON objects. ([#530](https://github.com/Romainlg29/earthkit/pull/530))

  Polygons of a `ShapeTable` whose rings do not repeat their first position keep their whole fill, outline and
  holes in every tile.

- `moveend`, `zoomend`, `rotateend` and `pitchend` wait for the release of a drag or a pinch: a pause while the pointer still holds the map no longer ends the move (a slow drag fired them many times a second). ([#519](https://github.com/Romainlg29/earthkit/pull/519))
- `NavigationControl` follows a turn or a tilt from the view on the ellipsoid, without casting a ray at the terrain each frame, and reads the exact view when the camera stops. ([#518](https://github.com/Romainlg29/earthkit/pull/518))
- Making a quantized-mesh terrain tile past the source's deepest level (cut from its parent's mesh while the tile is parsed) takes 3 to 5 times less main thread, with the same mesh: only the triangles the cut crosses are clipped, and the skirt's vertices are merged by integer keys instead of strings. ([#518](https://github.com/Romainlg29/earthkit/pull/518))
- Vector maps with many features draw sooner and hold less memory. Tiles no longer tessellate fills and lines that lie
  outside them, neighbour tiles are only loaded for draped labels and layers that reach past their tile, and the regions
  on screen are redrawn before hidden ones. The picture is unchanged. A pattern image used only by features outside a tile
  is no longer reported missing by that tile. ([#531](https://github.com/Romainlg29/earthkit/pull/531))
- Allocate less per frame: reading the camera's view no longer builds scale matrices for each ellipsoid intersection, nor short-lived result objects, and the kept shader pipelines are only walked when one is due for release. ([#517](https://github.com/Romainlg29/earthkit/pull/517))
- `ScaleControl` reads the ground at most ten times a second while the camera moves, and always once it stops: each read cast a ray at the terrain, up to 1.6 ms a frame. ([#518](https://github.com/Romainlg29/earthkit/pull/518))
- A `GeoJsonSource` over a `ShapeTable` now clusters its points (`cluster`) and draws line gradients (`lineMetrics`)
  straight from the table, without turning it back into GeoJSON, in less time and memory. Tiles over very long outlines
  are also cut faster. ([#524](https://github.com/Romainlg29/earthkit/pull/524))
- `GeoJsonSource` takes a `ShapeTable` as `data`: the worker cuts its tiles straight from the table, without building a GeoJSON
  object per feature. ([#521](https://github.com/Romainlg29/earthkit/pull/521))
- `updateData` on a `GeoJsonSource` that holds a `ShapeTable` no longer turns it back into GeoJSON: the table is kept
  and the changes are held beside it, so an edit no longer copies the whole data into objects on either thread. ([#526](https://github.com/Romainlg29/earthkit/pull/526))
- New `buildShapeTable` in `@earthkit/globe/vector`: builds a `ShapeTable` from a GeoJSON file's bytes, `Blob` or text in
  a worker, so the page neither parses nor builds, with an `AbortSignal`. A worker that cannot load leaves the build to the
  page; one that crashes rejects, and the next call starts a new one. `createShapeTableWorker` and the
  `@earthkit/globe/shape-table-worker` export are for bundlers that need their own factory. ([#527](https://github.com/Romainlg29/earthkit/pull/527))
- New `ShapeTable` in `@earthkit/globe/vector`: GeoJSON shapes and properties as compact typed arrays that move to a
  worker without a copy. Coordinates are kept to about 1 cm by default, or exactly with `precision: 'full'`.
  Heights are then 32-bit floats, exact to the millimetre up to about 16 km; satellite altitudes need `'full'`. ([#520](https://github.com/Romainlg29/earthkit/pull/520))
- Vector tiles with several style layers on one source layer (roads, labels) build faster: a feature is decoded once for all the lines, fills and labels drawn from it instead of once per style layer. ([#534](https://github.com/Romainlg29/earthkit/pull/534))
- Changing a map style source (`setData`, a paint property, `invalidate`) no longer redraws the map regions where that source draws nothing before and after the change. ([#536](https://github.com/Romainlg29/earthkit/pull/536))
- Terrain tiles keep the texture coordinates of their imagery layers once on the page instead of twice. ([#542](https://github.com/Romainlg29/earthkit/pull/542))
- Terrain raycasts (the view's centre, `unproject`, `queryTerrainElevation`, the scale bar) no longer test every triangle of each tile the ray crosses: a tile met by a second ray gets a bounding volume hierarchy over its triangles, built again when terrain edits move its heights, and rays walk it nearest first. They find the same hit, to the last bit, in a few microseconds where a 5,000-triangle tile took over 100. ([#519](https://github.com/Romainlg29/earthkit/pull/519))
- Unloaded building (and their depth), label and map-style tiles let go of their meshes, which three's renderer kept through their shared materials (the city example grew by 0.9 GB a minute), and the tiles' fade forgets unloaded tiles it kept to finish their fade quickly. ([#519](https://github.com/Romainlg29/earthkit/pull/519))
- Splitting a terrain tile for its imagery's detail takes 5 to 11 times less main thread, with the same children: only the triangles a split crosses are cut, each vertex's place against the splits is worked out once for the four children, and a material clone per child is no longer made and thrown away. A tile whose split fails is left as it was and drawn whole, without leaking the children's materials. ([#518](https://github.com/Romainlg29/earthkit/pull/518))
- Terrain tiles are split for their imagery's detail in a worker once the first view has loaded, with the same children as before to the last bit: 3 to 12 times less main thread and 8 to 40 times less garbage per split. The tile is drawn whole until its children arrive, as it was while it waited its turn. `idle` waits for those splits. `createTileSplitWorker` (on `Terrain`, `<Terrain>` and `ImageOverlayPlugin`, exported from `@earthkit/globe/tiles`, the worker's module at `@earthkit/globe/split-worker`) starts your bundler's worker instead; `null` splits on the main thread. Where workers are not available, tiles are split on the main thread as before; a worker that fails to load is reported once with the fix, and its tiles are split on the main thread. ([#522](https://github.com/Romainlg29/earthkit/pull/522))
- Map styles with widths, colours, opacities and label sizes that change with the zoom build their tiles faster: such a value is worked out once per zoom instead of once per feature. ([#535](https://github.com/Romainlg29/earthkit/pull/535))

## 0.1.0-beta.8

### Minor Changes

- Less garbage while the camera moves: selecting terrain and 3D Tiles tiles, and the raycasts of the ground behind scale bars, navigation controls and hidden pins, allocate a small part of what they did. `Terrain.raycast(raycaster, target)` is new: the nearest hit of a ray on the loaded terrain, without the objects of three's `intersectObject`. ([#471](https://github.com/Romainlg29/earthkit/pull/471))

  Terrain edited beyond a tile's heights while exaggerated is no longer culled or missed by raycasts too early.

### Patch Changes

- Less garbage on every frame over cities, labels, boats and scattered objects: terrain height reads, label collisions, the choice of building tiles, the check of what casts shadows, boat spray, wave probes, the ground kept under physics bodies and the GPU culling of scattered objects keep their numbers and lists from one frame to the next. ([#473](https://github.com/Romainlg29/earthkit/pull/473))
- Less garbage on every frame: `useEarthFrame`, `<Earth>` and `<EarthControls>` no longer copy React Three Fiber's canvas state (about 7 KB for each hook, each frame), and labels and 3D buildings choose their tiles without making new lists while the camera sees the same ones. `useEarthFrame` must sit inside the canvas, as documented: outside it, it now throws instead of joining whichever canvas came first. ([#472](https://github.com/Romainlg29/earthkit/pull/472))
- Moving objects no longer allocate: placing one (`Tracks`, `GeographicInstances`, `Anchor`, `toCartesian`) made about 120 bytes of garbage each time, 120 KB a frame for a thousand flights while the camera turned. Wind particles make less too. An instance or an anchor exactly at the north pole now stands upright. Some protected methods of `Tracks`, `Track`, `WindParticles` and `GeographicInstances` changed their arguments, for apps that extend these classes. `clampAboveTerrain` no longer reports a camera already lifted as moved again for a rounding error. ([#474](https://github.com/Romainlg29/earthkit/pull/474))
- Less garbage on every frame over cities: following what casts shadows, and reading terrain heights under buildings and labels, no longer allocate their numbers. ([#476](https://github.com/Romainlg29/earthkit/pull/476))
- Releases are published as npm's `latest`, betas included: install with a plain `npm i @earthkit/globe`, for every `@earthkit` package. The `beta` tag stays on `0.1.0-beta.7`, so drop `@beta` from your install commands. ([#470](https://github.com/Romainlg29/earthkit/pull/470))
- Less garbage per frame: writing a matrix or a shader uniform no longer boxes its numbers on WebGPU. Raster layers and the terrain's imagery layers made V8 store every three.js matrix and uniform array on the page with boxed numbers. ([#468](https://github.com/Romainlg29/earthkit/pull/468))

## 0.1.0-beta.7

### Patch Changes

- Fewer heap allocations in `Earth.update` when the camera is at rest: a bare `Earth` given `deltaSeconds` makes none of its own. ([#403](https://github.com/Romainlg29/earthkit/pull/403))

  For subclasses of `Earth`: `lastUpdateTimestamp` is a number that starts at `NaN`, `prepareFrame` no longer takes the time, the camera's limits are applied in `applyCameraLimits`, and `updateAnchors` is gone.

## 0.1.0-beta.6

### Minor Changes

- `@earthkit/globe/query` searches positions the app holds in typed arrays, up to millions, without an allocation per position. `queryVolume` finds those in a longitude-latitude box or a GeoJSON polygon between two heights (an airspace, with holes, across the antimeridian or around a pole), or in a sphere. `PositionGrid` is an optional index for many volumes at once, and `VolumeTest` tests one position at a time. ([#456](https://github.com/Romainlg29/earthkit/pull/456))

## 0.1.0-beta.5

### Patch Changes

- Rain and storm skies change much less when `quality: 'auto'` gives up the volume on a slow computer: clouds that do not show are now as dark as their own thickness makes them, and hide the brighter deck above them. Climbing through one of two stacked cloud layers no longer changes the haze and the sky in a single frame at its top. New on `AtmosphereContext`: `undrawnDeckBrightness`, which `@earthkit/clouds` sets. ([#449](https://github.com/Romainlg29/earthkit/pull/449))

## 0.1.0-beta.4

### Patch Changes

- Under an overcast, the sky between the ground and the farthest clouds no longer shows as a pale line along the horizon. ([#447](https://github.com/Romainlg29/earthkit/pull/447))
- See-through objects on `TRANSLUCENT_LAYER` no longer vanish against clouds: `@earthkit/clouds` draws its clouds behind them or over them by their distance. Within a layer's heights, an object fades into its clouds over about 300 m. `getTranslucentOnScreen` (`@earthkit/globe/nodes`) gives a render pass of your own what that layer drew at the pixel. ([#441](https://github.com/Romainlg29/earthkit/pull/441))

## 0.1.0-beta.3

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.2

### Patch Changes

- Fixed black and coloured patches (purple, teal, pink) in thick haze or rain on what stands close to the camera, along near-level rays: under about 10 km of visibility the haze's lookup underflowed there and lost blue, then green, then red. The sky's textures for visibility under about 20 km are generated once more, and an `exportTextures` file made for such air must be exported again; the others are still used. The doc of `getSunAndSkyIlluminance` now says to cap an exposure metered from it, as this light falls to nothing at night. ([#435](https://github.com/Romainlg29/earthkit/pull/435))

## 0.1.0-beta.1

### Minor Changes

- Lit cities at night: `<MapStyleSource windowLights>` lights the windows of 3D buildings as the sun sets, and `<Imagery nightLights>` shows a layer (city lights, streets) as light on the night side only. New `GroundPlane` in `@earthkit/globe/nodes`, a plane around the camera for a plugin's own ground maps. ([#415](https://github.com/Romainlg29/earthkit/pull/415))
- The sky between drawn clouds stays clear instead of turning the overcast's grey. New `atmosphere.drawnCloudShare` (0 to 1, default 0): how much of the clouds `sunOcclusion` describes is drawn over the sky; the background turns grey for the rest only. `@earthkit/clouds` sets it while installed, so the sky still turns grey where its clouds are fading out near the camera or still compiling. The skylight on the ground and the haze follow `sunOcclusion` as before. ([#408](https://github.com/Romainlg29/earthkit/pull/408))
- Clouds up close have torn, wispy edges and relief on their undersides at the `'ultra'` quality. A sea under cumulus now
  mirrors the separate clouds and the sky between them, instead of one closed grey deck. `AtmosphereContext.getSkyRadiance`
  takes a fourth argument, `layersDrawn`: 1 when your material draws the sky layers over its result, so their gaps stay clear. ([#413](https://github.com/Romainlg29/earthkit/pull/413))
- `WmsSource` and `WmtsSource` (and their components) drape map services. `MinimapControl` and `<NavigationMinimap>` show an overview map with what the
  camera shows outlined, from `earth.camera.getFootprint()`. Map styles read `symbol-height-offset` and `symbol-height-anchor`, which raise labels
  above the ground or to an altitude. ([#417](https://github.com/Romainlg29/earthkit/pull/417))

  For plugins: `GeographicLines` and `GeographicInstances` draw many lines and models from degrees and metres, on the globe and the flat map, and
  `usePluginSettings` hands a component's props to a plugin by value.

  Objects between the camera and space no longer turn dark with haze when the view ray misses the atmosphere.

- Models and buildings cast shadows from the sun: `<AtmosphereObjectShadows>` inside `<Atmosphere>` (`atmosphere.objectShadows.set()` in vanilla) makes the map style's 3D buildings and every mesh with `castShadow` shade the terrain, the sea and each other. `distanceMeters`, `mapSize` and `cascades` change live. Off by default. A shadow map is drawn again only when the view, a caster or the sun moved. ([#412](https://github.com/Romainlg29/earthkit/pull/412))
- `RenderPassInputs.requestFrame`: a render pass can ask for another frame where frames are drawn on demand. The built-in see-through pass uses it, so an object that reads the picture under it (`transmission`, `viewportTexture`) shows right on a still map too. ([#422](https://github.com/Romainlg29/earthkit/pull/422))
- The atmosphere's sun shadow map and sky layer map are drawn only when what they hold changed, instead of every frame: `SunShadowDefinition` and `SkyLayerDefinition` take a `revision` (a number that changes when the shadow or the layer would look different; without it, every frame as before). Clouds give theirs: with a 10 m/s wind both maps are drawn about 5 times a second instead of 60. ([#409](https://github.com/Romainlg29/earthkit/pull/409))
- Terrain edits: `TerrainEditSet` describes ground flattened inside a polygon, with a blend band, or raised and lowered by a
  grid of height deltas, in a local east-north frame. `Terrain.setTerrainEdits` and `<Terrain edits>` move the vertices of
  the loaded tiles they touch, so drawing, raycasts, `sampleElevation`, markers, terrain shading and the flat map all follow
  the edited ground, and `@earthkit/scatter` places its objects again on the tiles that moved. `sampleEditedHeightMeters` computes the same heights without three.js, for workers and servers. New
  skill: `edit-terrain`. ([#411](https://github.com/Romainlg29/earthkit/pull/411))
- `<Tileset url>` (vanilla `Tileset`, `earth.addTileset`) draws a 3D Tiles tileset (1.0 and 1.1, implicit tiling included): photogrammetry, buildings, point clouds and Gaussian splats, lit and hazed by the atmosphere, on the globe and the flat map. It counts as ground: the camera stays above it, and the pointer, drawing, measuring, anchors and the cameras of `@earthkit/controls` meet it as they meet the terrain (`earth.sampleGroundElevation`). `earth.pickTileset(screen)` reads the feature under a point with its properties. Cesium ion and other sign-ins go through `createPlugins`, and `inspect().tilesets` reports what loaded. ([#416](https://github.com/Romainlg29/earthkit/pull/416))
- `FirstPersonController` no longer sinks under the ground while terrain loads: over coarse tiles it stays above them by as much as they may be wrong, and comes down as finer ones arrive. New: `terrain.sampleElevationErrorMeters(longitudeRadians, latitudeRadians)` says how much the ground there may still move as finer tiles load. ([#420](https://github.com/Romainlg29/earthkit/pull/420))
- The sea rests while no water is in view: `Terrain.waterInView` says whether a tile on screen may show water, and `Water` runs no wave simulation and asks for no frame while none does. `Water.pausesOutOfView = false` keeps the waves going, for a mesh of your own that samples `waveSurface`. ([#409](https://github.com/Romainlg29/earthkit/pull/409))

### Patch Changes

- The atmosphere keeps its scattering texture in half floats on every device (8 MB instead of 16 MB on a desktop, 24 MB less at the peak of its generation), as phones and the baked file already did. ([#409](https://github.com/Romainlg29/earthkit/pull/409))
- A map with 3D buildings comes to rest: where some buildings had no terrain under them, the ground was read again every half second and frames kept being drawn for good. It is now read again only when the drawn terrain has changed. ([#422](https://github.com/Romainlg29/earthkit/pull/422))
- 3D buildings cost less over a city: tiles of buildings out of view are not drawn, fewer building and label tiles are loaded beside and behind the camera, and a shadow map is drawn again only once something in it moved enough to show. ([#423](https://github.com/Romainlg29/earthkit/pull/423))

  A tile of 3D buildings or labels whose download fails is asked for again three times instead of leaving a hole until the camera moves away, and what it replaces stays drawn meanwhile. A PMTiles archive reads its header and directories again after a failed read. Rendering on demand draws no frames while building tiles only download.

- Less GPU work per pixel: the Sun's and Moon's disks and the atmospheric refraction are computed for sky pixels only, and the scene pass and the map style's regions no longer store their antialiasing samples once resolved (about 32 bytes per pixel of the scene pass, written every frame). `AerialPerspectivePixel` (from `@earthkit/globe/nodes`) lost `celestialDirection` and `sunDisk`: subclasses of the node override its `celestialDirection` and `sunDisk` methods instead (`sunDisk` takes the pixel's angle as a second argument). ([#414](https://github.com/Romainlg29/earthkit/pull/414))
- The drawing overlay triangulates a polygon once instead of on every camera move and looks terrain heights up by numbers instead of text; the WebGL2 waves convert to half floats with the browser's own `Float16Array` where it has one; `@earthkit/globe/geodesy` no longer pulls in `3d-tiles-renderer`. ([#409](https://github.com/Romainlg29/earthkit/pull/409))
- A skyline keeps its towers a few kilometres from the camera: 3D buildings drawn at zoom 13 are read from the source's zoom 14 tiles, since OpenMapTiles data has no building heights above them (they stood as 8 m slabs). The low ones there keep only their roof, which costs less than the walls did. Feature queries read 3D buildings from the tiles they are drawn from, so a clicked building's id and state are those of the one on screen. ([#422](https://github.com/Romainlg29/earthkit/pull/422))
- New terrain tiles show faster: their flat-map attributes take less than half the time to compute, and tiles sharing a terrain shading (a sea) share its program lookup (0.4 ms down to 0.02 ms per tile). A terrain tile draws with 4 vertex buffers instead of 6. ([#414](https://github.com/Romainlg29/earthkit/pull/414))
- `terrain.sampleElevation` is about 4 times faster with a few hundred tiles on screen (3 to 0.7 µs a read): the tiles are listed once each time they change, and the tile of the last read is tried first. Buildings, labels and the plugins that read the ground follow. ([#422](https://github.com/Romainlg29/earthkit/pull/422))
- Fixed black dots seen from inside a cloud: the haze up to a point within half a metre of the camera (`createAerialPerspectiveAlongRay`, `getAerialPerspective`) was not a number. ([#414](https://github.com/Romainlg29/earthkit/pull/414))
- The skills and docs give the measured cost of 4× MSAA and of the haze per pixel, and what `<AtmosphereAerialPerspectiveVolume />` saves. ([#420](https://github.com/Romainlg29/earthkit/pull/420))
- Fixed speckles just below the horizon, over the sea most of all: the haze towards ground a little under the atmosphere's sphere was read past where the ray meets it. ([#414](https://github.com/Romainlg29/earthkit/pull/414))
- Fixed a map style's image atlas growing without end when images change size: a slot reused by a smaller image shrank for good. ([#414](https://github.com/Romainlg29/earthkit/pull/414))
- Map style labels no longer blink when the tiles they come from change places (panning slowly, zooming): the older tile keeps showing its names until the new one has its labels' heights, and both change places in one placement. ([#422](https://github.com/Romainlg29/earthkit/pull/422))
- Adding several imagery layers to a running map no longer throws while one of them still loads. ([#421](https://github.com/Romainlg29/earthkit/pull/421))
- Gaussian splats take less GPU time: their depth is written without discarding a fragment, and the faintest ones (under 2 % of a pixel's colour) are thinned out, their sum kept. ([#420](https://github.com/Romainlg29/earthkit/pull/420))
- Labels and 3D buildings near the camera keep their detail in large windows: past 128 tiles, the view's tile choice left whole those under the camera too (from about 1440x900 on, 600 m above a city drew zoom 13 labels and buildings). It now splits the largest tiles on screen first, so only far ones stay whole. ([#422](https://github.com/Romainlg29/earthkit/pull/422))
- One conversion from Earth-centred positions to latitude, longitude and height, about 2.5 times faster, shared by the terrain, the labels, drawing and the camera controllers; square roots instead of `Math.hypot` in per-frame code. ([#414](https://github.com/Romainlg29/earthkit/pull/414))
- The light of an overcast over the camera, and the light on the rain and snow, are looked up once per vertex of the full-screen pass instead of at every pixel (`AtmosphereCameraNodes.overcastRadiance`), and the haze's shader is about a quarter shorter. ([#409](https://github.com/Romainlg29/earthkit/pull/409))
- The package includes its `CHANGELOG.md`. ([#428](https://github.com/Romainlg29/earthkit/pull/428))
- The final shader no longer doubles in size with every render pass: a pass's input is written once instead of into both branches of the switch that skips a removed pass. Five passes over the atmosphere went from 5.6 MB of shader code to 0.43 MB, so effects and cloud layers compile much sooner. `LensDroplets` no longer computes the sky, haze and clouds twice per pixel while its drops show. ([#409](https://github.com/Romainlg29/earthkit/pull/409))
- Ground tiles whose download fails, of a map style or of raster imagery, are asked for again in the background, from half a second later up to a minute apart, instead of leaving the ground bare there. A tile the server does not have (404) is not asked for again. ([#429](https://github.com/Romainlg29/earthkit/pull/429))
- Sky pixels cost less: the airglow is skipped where the sun is up, and empty sky no longer reads the depth beside it. Same picture. ([#421](https://github.com/Romainlg29/earthkit/pull/421))
- An animated scene with a still camera (sea, clouds, rain) no longer selects the terrain's tiles every frame, and the image's render pipeline frees the full-screen textures three made for frames drawn before it was attached (about 9 MB at 480 × 300, more on a large screen). ([#409](https://github.com/Romainlg29/earthkit/pull/409))
- Turning or panning the camera drops fewer frames while terrain loads: tiles are parsed, and split for their imagery's detail, a few milliseconds a frame, where several could hold one. ([#433](https://github.com/Romainlg29/earthkit/pull/433))
- See-through objects drawn after the atmosphere (`TRANSLUCENT_LAYER`: aircraft trails, arcs, flow lines, translucent solids) take 0.4 to 0.9 ms of GPU time on an Apple M4 at 1440x900@2x instead of about 3: their depth is drawn in a target of its own, one sample per pixel, and the multisampled colour is dropped once resolved. ([#422](https://github.com/Romainlg29/earthkit/pull/422))
- Full-screen passes (FXAA, clouds, `Bloom`, `LensDroplets`) no longer allocate, clear and store a depth buffer nothing reads. ([#409](https://github.com/Romainlg29/earthkit/pull/409))
- A terrain that reads `terrainWaterMask` (a sea) no longer compiles its shader twice, once for tiles with a water mask and once for tiles without: the texture that stands in for a missing mask has the masks' format and filters. ([#409](https://github.com/Romainlg29/earthkit/pull/409))

## 0.1.0-beta.0

### Minor Changes

- 2ac006d: `<AnchorHtml position>` places your own HTML at a place, `<Anchor position>` holds three.js children, and `useAnchorDrag` drags either; the library draws no markup and injects no CSS. Positions are `[longitudeDegrees, latitudeDegrees, heightMeters]` tuples, also in core: the core `GeographicAnchor` is now `Anchor` (`earth.createAnchor(position)`, `anchor.setPosition(position)`) and `AnchorHtml` is its DOM twin. `Marker`, `Popup`, `useMarker`, `defaultOverlayStyles` and the `earthkit-*` CSS classes and variables are gone: render a popup as an `<AnchorHtml>` while something is selected. `Geocoder` no longer takes `marker` or `markerContainer`: draw the selection from its state.
- a99e5ee: The atmosphere splits into composable parts. Every optional feature is a child of `<Atmosphere>` that is on while mounted: `<AtmosphereStars>`, `<AtmosphereHeightFog>`, `<AtmosphereLightShafts>`, `<AtmosphereAerialPerspectiveVolume>` and `<AtmosphereStandInSky>`. `useAtmosphere(selector)` now reads the atmosphere's state from anywhere under `<EarthProvider>`, a panel outside the canvas included: the flags (`stars`, `heightFog`, `lightShafts`, `aerialPerspectiveVolume`, `standInSky`), `ready`, `lightShaftsReady` and `aerialPerspectiveVolumeReady` (false while the new shader compiles in the background), `instance` and `setHaze` (a live haze, remembered for each atmosphere that mounts later). Gone: the flat props `stars`, `heightFog`, `lightShafts`, `aerialPerspectiveVolume` and `standInSky` of `<Atmosphere>`, and the old `useAtmosphere()` (now `useAtmosphereInstance()`, inside `<Atmosphere>`). `parameters`, `cache`, `precomputedTextures` and the star map are now `initialParameters`, `initialCache`, `initialPrecomputedTextures` and `initialStarMap`, read at mount and warning in development when they change; a new haze goes through `setHaze`. Stars and the stand-in sky are off until their parts are mounted. Vanilla: `Atmosphere.store`, `Atmosphere.lightShafts` and `aerialPerspectiveVolume` are accessors that make a render pipeline rebuild, `Earth.atmosphereStore`. `@earthkit/weather/react` adds `<WeatherHaze>`, which applies a weather's haze live.
- c6e0f67: The first fill, line, text, raster or heatmap layer of a map style (or one whose shader changed) no longer stalls a frame
  while its shader compiles: the style's regions compile their shaders in the background and are drawn once they are ready,
  keeping what they showed meanwhile. `ImageryCompositor` lets a custom composition wait for that with `COMPOSITION_DEFERRED`.
- a3ab972: `<EarthControls>` takes its features as parts (`EarthControlsKeyboard`, `EarthControlsBoxZoom`, `EarthControlsDoubleClickZoom`, `EarthControlsCooperativeGestures`, `EarthControlsDefaults`), each on while mounted, and `useEarthControls(selector)` reads what is on from anywhere under `<EarthProvider>`; **breaking:** the `keyboard`, `doubleClickZoom`, `boxZoom` and `cooperativeGestures` props are gone. New headless `Navigation*` parts (`NavigationZoomIn`, `NavigationZoomOut`, `NavigationCompass`, `NavigationGroup`, `NavigationScale`, `NavigationView`, `NavigationFullscreen`, `NavigationGeolocate`) ship no CSS.
- 1fcb046: `<EarthProvider>` sits outside `<Canvas>`, owns the vanilla `Earth` and takes its settings (`initialView`, `view`, `viewTransitionSeconds`, `date`, `cameraLimits`, `plugins`), so a panel next to the canvas reads the same map as the components inside it (`useEarth`, `useEarthView`, `useEarthEvent`). `<Earth>` now only connects that instance to the canvas's renderer and frame loop (`renderPipeline` stays on it) and throws `<Earth> must sit inside <EarthProvider>` without one: wrap every `<Canvas>` in `<EarthProvider>` and move the props above onto it. Each provider is its own map, so several fit on one page.
- bf8e76d: Exports by subpath: `@earthkit/globe` keeps the everyday API and the rest moves to `/nodes`, `/rendering`, `/plugin`, `/atmosphere`, `/tiles`, `/vector` and `/geodesy`; `@earthkit/water/physics` and `/nodes`, `@earthkit/draw/geometry`, `@earthkit/boats/hull` and `@earthkit/scatter/placement` hold the rest of the plugin packages' names, and the root no longer re-exports them
- 95bab5b: Internal refactor of the globe's core, React layer, plugins, controls and view for the strict lint rules, no behaviour change. Changed public signatures:

  - `placeCameraAround(camera, target, east, north, up, headingRadians, pitchRadians, distanceMeters)` → `placeCameraAround(camera, placement: CameraPlacement)`.
  - `anchoredTransform(point, anchor, offset, rotationDegrees, tiltDegrees)` → `anchoredTransform(point, placement: AnchoredPlacement)`.
  - `anchorRotation(rotationDegrees, rotationAlignment, pitchAlignment, headingDegrees, pitchDegrees)` → `anchorRotation(options: AnchorRotationOptions, headingDegrees, pitchDegrees)`.
  - `geodeticToEarthCentered` drops its `offset` parameter: it writes at 0, 1 and 2; copy the values out to fill a larger array.
  - `new TranslucentCompositeNode(colorNode, depthNode, translucentColorNode, translucentDepthNode, camera, atmosphere)` → `new TranslucentCompositeNode(options: TranslucentCompositeOptions)`.
  - `Terrain.renderTiles(renderer, camera, target, material, clearColor, clearAlpha)` → `Terrain.renderTiles(renderer, camera, target, drawing: TerrainTilesDrawing)`.
  - `GlobeController.drag` and `FlatMapController.drag` (protected) take a `DragStep` (`{ point, ray, travelSeconds, smoothing }`) after the camera.
  - `EarthViewControls.enableDamping` gains a getter (the globe controller's `damping`), next to its setter.
  - `PluginManager.find` (protected) → `PluginManager.findInstallation`.
  - `useNavigationControl`, `useScaleControl`, `useGeolocateControl`, `useFullscreenControl` and `useViewControl` move to `src/react/controlHooks.ts` (same `@earthkit/globe/react` exports).

  Protected members moved to helpers the classes own:

  - `EarthCamera`: the screen rays (`setScreenRay`, `toScreen`, `unprojectOnSurface`, `intersectTerrain`, `raycastTerrain`, `lastTerrainRaycast`, `toFlatRay`, `intersectFlatMap`, `flatToPosition`) → `rays.*` (`CameraRays`); `getGlobeView`, `getFlatMapView`, `distanceToZoom`, `paddingOffset`, `readViewAround` → `placement.readGlobeView`, `.readFlatMapView`, `.distanceToZoom`, `.paddingOffset`, `.readAround` (`MapViewPlacement`); `limits`, `limitsChecked`, `outsideZoomLimits`, `cutMoveAtZoomLimit`, `checkedViewportUnchanged`, `cameraChangedSinceCheck`, `rememberCheckedCamera`, `checkedMatrix`, `checkedDistanceMeters` → `limitKeeper.*` (`CameraLimitKeeper`); `planEase`, `planFlight`, `resolveTarget`, `followEndHeight`, `centerPath` → `planner.*` (`CameraAnimationPlanner`); `animation`, `startAnimation`, `stopAnimation`, `stepAnimation`, `stepRunningAnimation` → `animator.start`, `.stop`, `.step`, `.stepFrame` (`CameraAnimator`); `tracking`, `track`, `endTracking`, `stepTracking`, `planArrival`, `readTrackedPosition`, `trackedTerrainHeight` → `tracker.start`, `.end`, `.step`, `.planArrival`, `.readPosition`, `.terrainHeight` (`CameraTracker`); `fitCamera`, `refineFit`, `measureBoundsOnScreen` → `fitter.fitCamera`, `.refine`, `.measureBoundsOnScreen` (`CameraFitter`).
  - `Earth`: `appTerrain`, `styleTerrain`, `followedStyles`, `styleRootWarnings`, `mapStyleSources`, `followStyles`, `applyStyleRoot`, `updateStyleTerrain` → `styles.appTerrain`, `.styleTerrain`, `.followed`, `.warnings`, `.mapStyleSources`, `.follow`, `.applyRoot`, `.updateTerrain` (`EarthStyles`); `atmosphereHaze`, `settingHaze`, `setAtmosphereHaze`, `applyAtmosphereHaze` → `haze.parameters`, `.set`, `.apply` (`AtmosphereHaze`); `unknownQueryLayers`, `screenBoxOverlapsClip`, `warnUnknownQueryLayers` → `featureQuery.*` (`RenderedFeatureQuery`).
  - `Terrain`: `shadingWarmUp`, `retiredWarmUp`, `warmUpShadings`, `updateShadingWarmUp`, `swapWarmedShaders`, `disposeWarmUp` → `warmUps.current`, `.retired`, `.start`, `.update`, `.swap`, `.dispose` (`TerrainShadingWarmUps`).
  - `Atmosphere`: `precomputedTextures`, `precomputedTexturesKey`, `precomputedTexturesDownload`, `loadPrecomputedTextures` → `precomputed.source`, `.key`, `.download`, `.loaderFor` (`PrecomputedTextures`); `pendingHaze`, `applyPendingHaze`, `staging`, `prepareStaging`, `releaseStaging` → `hazeStaging.pending`, `.applyPending`, `.set`, `.prepare`, `.release` (`HazeStaging`).

- 229fa58: Adding or removing an imagery layer (or a draped layer) once the terrain is on screen no longer compiles the ground's shader in the middle of a frame. The terrain's tiles share one shader built for a layer count: a layer past it compiles in the background, as a terrain shading change does, and the new layer shows once its shader is ready; a layer taken away leaves its slot empty, skipped by the shader at no measurable cost, so nothing compiles. Tiles loaded afterwards take the same shader instead of one of their own.
- 284821b: Every React component now makes its vanilla instance once per mount with the new `useInstance(create, dependencies)` hook (exported from `@earthkit/globe/react`, for your own components and plugins too), which disposes it on unmount and keeps one live instance through StrictMode's double mount, so `<Earth>`, `<Atmosphere>`, `<Water>`, `<Marker>`, `<Popup>` and the headless controls no longer leak or dispose early. `<Terrain>` and `<Imagery>` build in the commit that mounts their sources, without an extra render, and changing `<Earth initialView>` after mount now warns in development and says to remount with a `key`.
- 8221a7d: A shader pipeline nothing draws with any more is kept for a minute (64 at most) instead of thrown away at once: objects that go and come back (a scatter placed again after a setting changes, terrain tiles reloaded, a layer switched off and on) draw at once with it instead of compiling it again in the frame they return. `Earth.update` releases those left unused; `earth.inspect().shadersKept` counts them. Wraps three r187's private `Pipelines._releasePipeline` and `_releaseProgram`.
- 1793294: One render pipeline: `<RenderPipeline antialiasing dithering>` inside `<Earth>` hosts it, an `<Atmosphere>` inside it is composited and screen effects (`<Bloom>`, `<Precipitation>`, `<Effect>`) inside it register their passes; they throw outside one, stating the fix. `<Atmosphere antialiasing dithering renderPipeline>`, `<Earth renderPipeline>`, `EarthRenderPipelineHost` and `useClaimRenderPipeline` are gone: put `<RenderPipeline>` around the atmosphere and effects, and leave it out to build the pipeline output yourself (an `<Atmosphere>` outside one is not composited). Screen effects get one `active` state in place of `enabled` and `standby` (`effect.active = false` removes the pass; the weather's effects still stand by while there is nothing to draw), and `inspect()` reports `{ active, registered, drawing }`.
- ea72287: Breaking: plugins install through providers. `<EarthProvider plugins>` and `usePlugin` are removed; `createPluginStore` (with `StatefulPlugin`) makes a plugin's provider and selector hook, and `useInstallPlugin` is what a plugin package's own components use. `@earthkit/draw` gets `DrawProvider` and `useDraw(selector)` (state, actions and `instance` in one store, like `useEarth`) and `@earthkit/measure` gets `MeasureProvider` and `useMeasure(selector)`; `useDrawState`, `useMeasureState` are removed, and `useDrawEvent` and `useElevationProfile` read the provider instead of taking an instance.

  Migration: replace `<EarthProvider plugins={[draw]}>` and `useDrawState(draw)` with `<DrawProvider>` inside `<EarthProvider>` and `useDraw(state => state)` (`const [mode, setMode] = useDraw(s => [s.mode, s.setMode])`); `useDraw()` is the `Draw`. Likewise for `Measure`. For any other plugin, `createPluginStore({ name, create })`.

- e8021f7: Sky layers (`registerSkyLayer`, the clouds' reflections in the sea) are drawn into a cached texture of every direction
  from the ground under the camera, `atmosphere.context.skyLayerMap`, which the sky's reflections read. Installing or
  removing the clouds no longer recompiles every lit shader: only the map's pass compiles, in the background. A glossy
  pixel reads one texel instead of a cloud lookup; new `altitudeMeters` on a sky layer lets reflections meet it where it
  stands (the clouds give their layer's height). The sun shadow map's far cascade now reaches the camera's horizon, the
  whole globe from orbit, as before the map. Both passes are drawn with the scene's camera. Removed:
  `AtmosphereLight.skyLayers`.
- 697c53a: Breaking: `useEarthState` (the 10 Hz polling hook) is removed. `useEarth(selector)` and `useEarthView(selector)` read stores that the Earth writes from its frame loop only when a value changed, with shallow comparison so inline tuple selectors never loop and a component renders only when a picked field changes; `useEarth()` still returns the `Earth`. New: `createStore`, `shallowEqual`, `Store`, `useStore`, `EarthState`, `EarthViewState`, and `earth.store` and `earth.viewStore`.

  Migration: replace `useEarthState()` with `useEarth(state => state.loaded)` or `useEarthView(view => view.zoom)`; for tile and memory figures call `earth.inspect()` in a handler or `useEarthFrame`.

- f74a2d3: `<StyleLayer>` takes `onClick`, `onDoubleClick`, `onContextMenu`, `onPointerMove`, `onPointerEnter`, `onPointerLeave`, `cursor`, `hoverState` and `tolerancePixels`; `useEarthEvent` loses its `layers` option, and `useLayerCursor` and `useHoverFeatureState` are removed.
- 8a2f088: `<StyleLayer>` props are a union on `type`, with `paint`, `layout` and `filter` typed from the MapLibre style-spec (a misspelled or wrong-type property is a compile error), `style` and `setStyle` take a `StyleSpecification`, and `setPaintProperty`, `setLayoutProperty` and `setFilter` take typed values. A plugin's layer type is a generic argument: `<StyleLayer<'striped-fill'> />`. New exported types: `StyleLayerPaint`, `StyleLayerLayout`, `StyleFilter`, `StylePropertyValue`, `StyleSpecification`, `ExpressionSpecification` and the other style-spec names.
- 3eadae3: Sun shadows (`registerSunShadow`, such as the clouds') are drawn into a cached shadow texture around the camera,
  `atmosphere.context.sunShadowMap`, which every lit material and the light shafts read. Adding or removing a shadow no longer
  recompiles every lit shader: only the map's own pass compiles, in the background, so it no longer freezes the page. New `topAltitudeMeters` on a sun shadow: points above it are sunlit (the clouds give their
  layer's height). Removed: `AtmosphereLight.sunShadows` and the `sunShadows` option of `AerialPerspectiveNode`, which
  now read the map.
- 16ce877: Positions are `[longitudeDegrees, latitudeDegrees, heightMeters?]` tuples in the core camera, anchor and geodesy APIs: `MapView` and `MapViewChange` hold a `center` tuple (`camera.jumpTo({ center: [6.86, 45.83], zoom: 12 })`), `CameraView` too, and `project`, `unproject`, `queryTerrainElevation`, `follow`, `orbit`, pointer events, `greatCircleDistanceMeters` and the geocoder's results take or return tuples. `GeographicPosition` is removed.
- 83c809a: Positions are `[longitudeDegrees, latitudeDegrees]` tuples: `UserLocation.position`, `getSubsolarPoint`, `WaveProbe.setPoints`, `useWaveProbe`, and the `position` of a `WaveBuoyancy` hull and a `WavePressure` pose.
- 2e4e148: Callbacks are read through React 19.2's `useEffectEvent`, so the `react` peer range starts at 19.2 and an inline arrow function reloads nothing: `createWorker`, `transformRequest` and `onStyleImageMissing` on the sources, `<Terrain material>`, and the event handlers of the hooks and components. `createMaterial` is renamed `material` (`Terrain` option and prop, `TerrainStyle.material`); a new `material` function applies to tiles loaded afterwards, so remount `<Terrain key>` to restyle.
- e054485: Breaking: `<Water>` is a provider. It makes the `Water` plugin and `useWater(selector)` reads its state (resolved settings, which parts are on, `quality`, `setQuality`, `instance`) from anywhere under it; `<Boat>` and `useWaveProbe`, `useWaveBuoyancy` and `useWavePressure` read the sea from it, so the `water` prop, the `water` argument and `<Water ref>` are gone. The sea's parts are children, each on while mounted: `WaterWaves`, `WaterWaveMesh` and `WaterSeafloor` replace the `waves`, `waveMesh`, `depthFromElevation` and `seafloorFromShore` props, and `BoatWake` and `BoatSpray` replace `<Boat wake spray>`. `@earthkit/globe` gets `QuantizedMeshWaterMask` in place of `<QuantizedMeshSource waterMask>`; a React `QuantizedMeshSource` no longer reads the water mask unless that child is mounted (vanilla keeps `waterMask: true`), and `useStableValue` and `useStableCallback`, so option objects and worker factories compare by value instead of through `JSON.stringify`. In core, `Water` is a `StatefulPlugin` (`getState`, `subscribe`) with `setFeature`, and `QuantizedMeshSource` has `setWaterMask`.

  Migration: `<Water ref={setWater} preset="calm" depthFromElevation />` and `<Boat water={water} wake spray />` become `<Water preset="calm"><WaterWaves /><WaterWaveMesh /><WaterSeafloor source="elevation" /><Boat><BoatWake /><BoatSpray /></Boat></Water>`; `<QuantizedMeshSource waterMask>` becomes `<QuantizedMeshSource><QuantizedMeshWaterMask /></QuantizedMeshSource>`; `useWaveBuoyancy(water, hull)` becomes `useWaveBuoyancy(hull)` under `<Water>`; `<Boat longitudeDegrees latitudeDegrees>` becomes `<Boat position={[longitudeDegrees, latitudeDegrees]}>` (and `new Boat({ position })`, `boat.setPosition({ position })`).

### Patch Changes

- 5ba7071: Per-frame paths no longer allocate: the imagery compositor's frame tasks and `prioritize`, label placement's own work (its collision grid, sort, fades and distances; its caller still allocates a little per frame), the camera's unplaced check, and the draw hit test's own work (the app's `project` callback still allocates per vertex).
- bb971e8: A new haze applies live. `atmosphere.setParameters(parameters)` and new `parameters` on `<Atmosphere>` that change only
  the haze (`fromVisibility`, `fromAerosol`: `HAZE_PARAMETERS`) update uniforms and reload the lookup textures in place.
  Neither the sky's nor the lit materials' shaders compile, so there is no frame freeze; other fields still need a new
  atmosphere. An atmosphere now keeps its own copy of the parameters it is given. `@earthkit/weather`: `weather.driveHaze(atmosphere)`
  applies the weather's haze live; `useWeather`'s `atmosphereKey` changes only with `atmosphereOverrides`, so
  `<Atmosphere parameters={weather.atmosphereParameters}>` needs no key.
- ebfe234: `atmosphere.reload()` and a new haze (`setParameters`, `<Atmosphere parameters>`, `@earthkit/weather`) keep the sky on screen
  while the new lookup textures load into a second set aside, then copy them in and switch the haze's uniforms in the same
  frame: no stand-in sky, no unhazed frame in between. `reload({ keepSky: false })` refills the textures in place as before.
- 487c7e2: `atmosphere.reload({ cache, precomputedTextures })` loads the lookup textures again in place, with new loading options,
  instead of remounting the atmosphere (which compiled every lit shader again and froze the frame). `atmosphere.standInSky`
  (and the `<Atmosphere standInSky>` prop) now turns the stand-in sky off and on at run time without a compile, in an
  atmosphere built with one. The playground's loading example applies its switches this way.
- 50c17ca: Refactor the screen labels (`ScreenSymbols`, internal) for the strict lint rules, with no change to placement, collision, fades or occlusion; its protected API for subclasses is reshaped.

  `ScreenSymbols` keeps its public methods and delegates to helpers (each a `protected readonly` field):

  - `effects` (`SymbolEffectMaterials`): `symbolEffects` → `effects.registry`, `unsubscribeSymbolEffects` → `effects.unsubscribe`, `effectMaterials` → `effects.materials`, `missingEffects` → `effects.missing`, `getEffectMaterial` → `effects.materialFor`; `applySymbolEffects` stays and calls `effects.apply`.
  - `projector` (`LabelProjector`): `projectLabels` stays and calls `projector.project`. `layoutLineGlyphs` → `projector.lineGlyphs.layout` (takes `tile, index, scale, heightMeters`; the view, matrix and screen size come from `lineGlyphs.setFrame`), `walkGlyphs` → `projector.lineGlyphs.walk`, `lineGlyphBoxes` → `projector.lineGlyphs.boxes`, `projectPathPoint` → `projector.lineGlyphs.projectPathPoint`, `shiftLineGlyphs` → `projector.lineGlyphs.shift`.
  - `occlusion` (`TerrainOcclusion`): `occlusionCursor` → `occlusion.cursor`; `occludeByTerrain` stays and calls `occlusion.occlude`.
  - `labelPosition` and `pathPosition` are module functions in `symbols/labelPosition.ts`: `labelPosition(tile, index, flatView, heightMeters)` and `pathPosition(tile, pathPoint, flatView, anchor)`, with `flatView` null on the globe.
  - `writeState` stays and calls `writeSymbolState`; `update` and `setTileSymbols` are split into the protected steps `trackCamera`, `choosePyramid`, `isIdle`, `runPass`, `placeLabels`, `createTileMesh`, `collectWaitingTiles` and `releaseTileDrawing`.
  - Line label boxes and the per-frame tile choice no longer allocate each frame.

- 05b0571: Refactor the atmosphere and the tile plugins for the strict lint rules, with the same shaders, lookup textures and stand-in sky. Signatures that took more than four parameters take one object:

  - `new AerialPerspectiveNode(context, color, depth, camera, options)` → `new AerialPerspectiveNode(context, color, depth, { camera, ...options })` (`AerialPerspectiveNodeOptions`, exported from `@earthkit/globe/nodes`).
  - `AtmosphereModel.getTransmittance(texture, radius, viewZenithCosine, distance, rayIntersectsGround)` → `getTransmittance(texture, ray)` (`TransmittanceRay`).
  - `AtmosphereModel.getSkyRadiance(textures, cameraPosition, viewDirection, sunDirection, viewCamera)` → `getSkyRadiance(textures, ray, viewCamera)` (`SkyRay`).
  - `AtmosphereModel.getSunAndSkyIrradiance(textures, pointPosition, normal, sunDirection, up)` → `getSunAndSkyIrradiance(textures, surface)` (`IrradianceSurface`).
  - `NightSky.getMoonRadiance(...)` → `getMoonRadiance(ray)` (`MoonRay`); `NightSky.getAirglowRadiance(...)` → `getAirglowRadiance(ray)` (`AirglowRay`).
  - `SunShadowMap.update(renderer, camera, registry, cameraPositionMeters, sunDirection, altitudeKilometers)` and `SkyLayerMap.update(renderer, camera, registry, cameraPositionMeters, altitudeKilometers)` → `update(renderer, camera, registry, view)` (`AtmosphereMapView`, exported from `@earthkit/globe/atmosphere`).
  - `getSunEclipticCoordinates` and `getMoonEclipticCoordinates` take an optional `target` (a new object when it is left out, as before).

  Protected members for subclasses:

  - `AerialPerspectiveNode.fogged(light, cameraNodes, worldDirection, distanceKilometers, coverage)` → `fogged(light, ray, coverage)`; the pass is built by the new protected `createPixel`, `shade`, `shadeGeometry`, `shadeBackground`, `overSky` and `blendStandInSky`.
  - `AtmosphereModel.viewCoordinates(camera, radius, radiusTimesCosine, viewDirection, sunDirection)` → `viewCoordinates(viewRay, sunDirection)`; added `scatteringMapping`, `skyRadianceSteps` and `sunZenithLimitUnit`, whose steps still dispatch through the model.
  - `AtmosphereTextures`: every protected method stays; added the steps `prepareUnits`, `preparePrecomputedUnits`, `storeAfterGenerating`, `copyPassContext`, `measureWaiterLatency`, `runTimedBatch`, `runUntimedBatch` and `timedBatchCount`.
  - `HeightFog`: added `fogSpan`, `integrateFog` and `fogLight`.
  - `StandInSky`: added `fillState` and `fillTexels` (one fill's scratch, reused), and `createTables`, which a subclass overrides to return its own `StandInSkyTables`.
  - `StandInSky` delegates its CPU tables to a protected `tables` (`StandInSkyTables`): `densities` → `tables.densities`, `transmittances` → `tables.transmittances`, `rowSamples` → `tables.rowSamples`, `sunTransmittanceScratch` → `tables.sunTransmittance`, `scatteredScratch` → `tables.scattered`, `densityOffset` → `tables.densityOffset`, `tabulateDensities` → `tables.tabulateDensities`, `tabulateTransmittances` → `tables.tabulateTransmittances`, `horizonCosine` → `tables.horizonCosine`, `lookUpTransmittanceToSun` → `tables.lookUpTransmittanceToSun`, `scatterAlongRow(transmittances, radialSun, viewSunCosine, rayleighPhase, miePhase)` → `tables.scatterAlongRow(transmittances)` (the angle in `tables.column`). `fill` stays on `StandInSky`. `StandInSkyTables` and its types are exported from `@earthkit/globe/atmosphere`.
  - `RasterDemTerrainPlugin.createTile(x, y, z, ...)` → `createTile({ x, y, z }, ...)`, `fetchAncestor(url, x, y, z, ...)` → `fetchAncestor(url, { x, y, z }, ...)`, `parseDemTile(buffer, tile, info, url, abortSignal)` → `parseDemTile(buffer, tile, url, abortSignal)` (the info read from the tile).
  - `EarthTilesRenderer`: added `measureFlatBox`.
  - `TilesFadePlugin` keeps 3DTilesRenderer's own fade material manager and replaces its `prepareMaterial` for node materials, instead of a subclass of it.

  Also exported, as types for the protected signatures: `FoggedRay`, `AerialPerspectivePass` and `AerialPerspectivePixel` from `@earthkit/globe/nodes`; `FogSpan`, `PacedRun`, `UnitRequest`, `PreparedUnits`, `StoreRequest`, `CopyPassContext`, `ViewRay`, `SkyRadianceSteps`, `StandInSkyFill`, `StandInSkyTexels` and `StandInSkyColumn` from `@earthkit/globe/atmosphere`.

  `RasterDemSource` given a relative URL outside a page (no `location`, as in Node) now throws an error that asks for an absolute URL, instead of resolving it against `http://localhost/`.

  The terrain worker's answer carries the surface alone: the raster's width moved to the surface (`rasterWidth`).

- 01e181f: Refactor the vector renderer for the strict lint rules; the protected API for subclasses of `MapStyleOverlay` and `MapStyle` is reshaped.

  `MapStyleOverlay` delegates its protected state and methods to helpers (each a `protected readonly` field):

  - `regionDrawer`: the region scene and camera, `scratch` and `getScratch`, the background (`background`, `backgroundPattern`, `backgroundPatternMesh`, `setBackgroundPattern`; `backgroundColor` and `backgroundMaterial` are gone), `shapeMaterials`, `textMaterial`, compile waits (`markForBackgroundCompile`, `waitForCompile`, `waitingForCompile`, `removeCompileListener`) and, in its `offscreen` passes, the offscreen layers (`layerScene`, `layerTarget`, `layerTexture`, `placeholderLayerTarget`, `compositeScene`, `getLayerTarget`; `clearColor` → `regionDrawer.offscreen.clearColor`; `renderWithOffscreenLayers` is gone).
  - `regionTextures`: `regions`, `loadingRegions`, `recompositions`, `staleRegions`, `visibleRegions`, `queuedTargets`, `waitedRegions`, `markRegionsStale` (now `markStale`), `recomposeStaleRegions`, `recomposeRegion`, `startRecompositions`, `loadRegion`, `acquireBuckets`, `getDrawnRegions`, and `getQueryTiles` (now `queryTiles`).
  - `sync` (`receiveStyleChanges` → `sync.receive`, `snapshotSequence` → `sync.snapshotSequence` (set with `sync.snapshotTaken`), `styleWork` → `sync.styleWork`, `enqueueStyleWork` → `sync.enqueue`, `sendStyleCommands` → folded into `sync.receive`, `sendFeatureStates` → `sync.sendFeatureStates`, `reloadStyle`, `rebuildTiles`, `redrawRegions`, `regionDrawsSource`, `applyStyleResult` and `applyImageChange` → the same names on `sync`, `pruneImageUsers` → `sync.pruneImageUsers`).
  - `styleImages` (`imageQueue` → `styleImages.queue`, `imageUsers` → `styleImages.users`, `recordImageUsers` → `styleImages.recordUsers`, `reportedMissingImages` → `styleImages.reportedMissing`; `onStyleImageMissing` is read from the options; `images` and `imagesSent` stay as accessors on the overlay).
  - `layerTypes` (`customLayerTypes` → `layerTypes.types`, `heatmap` → `layerTypes.heatmap`, `styleLayerTypes` → `layerTypes.registry`, `layerTypesScheduled` → `layerTypes.scheduled`, `unsubscribeLayerTypes` → `layerTypes.unsubscribe`, `warnedLayerTypes` → `layerTypes.warnedTypes`, `getCustomLayerType` → `layerTypes.get`, `scheduleLayerTypes` → `layerTypes.schedule`, `sendLayerTypes` → `sync.sendLayerTypes`, `pruneCustomLayerTypes` → `layerTypes.prune`, `reportMissingLayerTypes` → `layerTypes.reportMissing`, `layerTypeDefinition` → `layerTypes.definition`, `maximumReachPixelsAt` → `layerTypes.maximumReachPixelsAt`).
  - `featureStates` (`featureStateVersion` → `featureStates.version`, `featureBuckets` → `featureStates.colors` and `featureStates.rebuild`, `inFlightVersions` → `featureStates.inFlight`, `countInFlight` → `featureStates.count` (with `beginRequest` and `endRequest`), `pruneFeatureStateChanges` → `featureStates.prune`, `indexFeatures` → `featureStates.index`).
  - `tileLayout`: `sourceTileZoom`, `sourceDrawnAt`, `sourceRectangles`, `getSourceRectangles`.

  Also on `MapStyleOverlay`:

  - `getRegionTiles`, `drawRegion`, `reportMissingImages` and `requireBackend` stay on the overlay, and overriding them still takes effect everywhere. `drawRegion` takes one `RegionContents` (range, level, tiles, buckets) instead of four parameters; `RegionContents`, `RegionTile` and `LoadedBucket` are exported from `@earthkit/globe/vector`.
  - Added protected `loadBucket`, `processTile` and `disposeBucket`, the tile cache's load and dispose steps.
  - `detachStyle` replaces `unsubscribe`, `removeStyleDataListener` and `detachSourceQueries`.
  - `options` holds only `requestHeaders`, `localFontFamily`, `maximumZoom`, `createWorker` and `spritePixelRatio` (no `baseUrl`, `retainedTileBytes`).
  - `assertSource` and `querySourceFeaturesInBounds` are module functions now, not methods.
  - `queryRenderedFeatures` and `querySourceFeatures` are no longer `async` methods; they still return promises and reject on a wrong source id.
  - Disposing the overlay while its worker was starting no longer leaves a main-thread backend running.

  On `MapStyle`: its change stream moves to a protected `changeStream` helper (`MapStyleChangeStream`, internal, not exported from the entry) (`listeners`, `pending`, `pendingEvents`, `flushScheduled`, `currentSequence`, `scheduleFlush`, `flush` and `hasListeners` are gone from `MapStyle`); `subscribe`, `sequence`, `emit` and `queueEvent` stay. `resolveResource` is no longer an `async` method; it still returns a promise.

- ecb2dfa: `eastNorthUpAxes(longitudeRadians, latitudeRadians)` in `@earthkit/globe/geodesy` gives the local east, north and up unit vectors at a position.
- 3b72275: First beta: every `@earthkit` package moves from the `alpha` to the `beta` dist-tag (`npm i @earthkit/globe@beta`). The
  APIs may still change before 1.0.
- c67ac7c: A large GeoJSON source (more than 4096 features, in a style, `addSource`, `<GeoJsonSource>` or `setGeoJsonSourceData`) no
  longer holds the main thread while it is handed to the vector tile worker: its features are sent in pieces, a few
  milliseconds per task, instead of one structured clone (about 90 ms for 100 000 points).
- 756daff: Every export of the root, `/react` and `/plugin` entry points has a description and an `@example` that typechecks against the source.
- 5c0a28d: The globe's two-finger pinch keeps the heading and tilt: pinching back in from far out no longer spins the view.
- 34feeb3: The globe's wheel zoom in keeps the heading and tilt: zooming back in from far out no longer spins the view.
- 1cc78bc: The terrain draws with up to its 10 imagery layer slots on WebGPU again: each layer's UVs took a vertex buffer of their own, and with the terrain's own six attributes a third imagery layer passed WebGPU's limit of 8, so the ground vanished. The layer UVs now share one interleaved buffer. Adding an imagery layer while its tiles are on screen no longer throws from the frame's update (a region with no range yet, or a tile unloaded before the layer reached it).
- 420dfa9: An imagery layer with an opacity below 1 no longer draws too dark: the ground's blend applied the opacity to the layer's colour twice (once with its alpha), so a layer at opacity 0.5 showed a quarter of its colour over half of what is below. Straight-alpha layers now take the opacity on their alpha only; premultiplied draped layers are unchanged.
- 8a3e6df: Every export of `@earthkit/globe/nodes`, `/rendering`, `/atmosphere`, `/tiles`, `/vector` and `/geodesy` has a description, and every function and class an `@example`; lint and the reference build fail on a missing one.
- b579386: A map style's labels and 3D buildings compile their shaders in the background the first time they draw: adding a style, or a style's first symbol or fill-extrusion layer, at runtime no longer stalls a frame while the driver compiles them (they show a few frames later, and `load` and `idle` wait for them). Once they have been drawn, a new shader (buildings turning translucent, a symbol effect, a change of lights) compiles at once, as before, so what is on screen never blinks out.
- f692118: The packages now build for ES2024, and the code follows a strict type-aware lint with no change in behaviour.
- 0219cfd: Internal refactor of the style worker's `MapStyleProcessor` for the strict lint rules, no behaviour change. The class
  (internal, not exported from an entry point) now composes collaborators, so its protected members moved:

  - `document`, `options`, `hooks`, `layers`, `layerTypes`, `images`, `glyphs`, `colorTable`, `fetchers`, `featureStates` → `style.*` (`StyleState`)
  - `acceptFeature`, `featureId`, `stateLayerOf`, `layerNameOf`, `isVectorSource`, `toSourceFeature` → `style.*`; new `style.source`, `style.stateOf`, `style.featureSource`
  - `rawTiles` → `rawTiles.decodedTiles`; `rawRasterTiles`, `rawRasterBytes`, `rawRasterGeneration`, `reportedRasterSources`, `fetchedTiles`, `revalidatedTiles` → `rawTiles.*` (`RawTileCache`)
  - `getRawTile(sourceId, x, y, z, signal)` → `rawTiles.getTile({ sourceId, x, y, z }, signal)`; `dropRawTiles` → `rawTiles.dropSource`;
    `forgetRawRaster`, `rememberRawRaster` → `rawTiles.forgetRaster`, `rawTiles.rememberRaster`; the raster fetch in `processRasterTile` → `rawTiles.getRasterBytes`
  - `loadSource` → `sources.load`; `fetchSource`, `usedSources`, `readsRightSourceType`, `pendingSources`, `failedSources` → `sources.*` (`StyleSources`)
  - `addShape` → `shapes.add`; `lookUpPattern`, `translateGeometry`, `shapeTranslate`, `lineGradientRamp`, `lineGradients`, `warnedLineGradients`,
    `warnedTranslateAnchors`, `translateByLayer` → `shapes.*` (`ShapeLayers`)
  - `placedLabels`, `rememberLabels`, `getPlacedLabels` → `queries.*` (`FeatureQueries`, which also answers `querySourceFeatures`)
  - `globalState` → `globalState.values`; `globalStateOverrides` → `globalState.overrides`; `refreshGlobalState` → `globalState.refresh` (`GlobalState`)
  - `applyCommand`, `rebuildForGlobalState`, `layerOrderBySource` → `styleCommands.ts`
  - `computeSummary`'s parts, `summarizeSource`, `backgroundAt`, `backgroundPatterns` → `styleSummary.ts`
  - `processExtrusionTile` → `extrusionTile.ts`; the draped part of `processTile` → `processDrapedTile` in `drapedTile.ts`
  - `createSymbolCandidate`, `symbolText`, `loadGlyphs` (→ `loadCandidateGlyphs`) and the candidate loop of `processSymbolTile` (→ `collectScreenSymbols`) → `symbolCandidates.ts`
  - `layoutLabels` → `layoutDrapedLabels` in `drapedLabels.ts`; `layoutIcon` and the screen label layout → `ScreenSymbolLayout` in `screenSymbolTile.ts`
  - module exports: `planePatternMapping`, `TilePlacement` → `tileGeometry.ts`; `iconPaddingPixels` → `layerProperties.ts` (`resolveTokens` is still re-exported)

- 1fd439c: Fewer freezes on settings changes. The clouds' `shadows` setting is now a uniform once the shadow was on: turning it off and on again compiles nothing, where it rebuilt every lit shader and the frame's composite before. And a render pass that a plugin registers again under the same name (the clouds' quality, a volumetric toggle) now compiles in the background, the previous frame staying on screen, instead of all at once, and the clouds stay drawn while their new shader compiles. Only a pass that goes away, or a new atmosphere, still shows at once.
- 86df9aa: Removing a render pass (turning the clouds or a screen effect off) compiles the pipeline's new composite in the
  background, as adding one does, instead of freezing the page while it compiles. The output shown meanwhile skips the
  removed pass from the next frame (a pass whose output is a texture node draws until the new output shows). What a pass owns (`disposeOnRebuild`) is still freed when the output that drew it goes.
- 1e040b8: A style change no longer copies every GeoJSON source's features on the main thread: the earth reads the style's root on each change through `getStyle()`, which deep-copied the whole document, so with a 100,000-feature source each `addLayer`, `removeLayer` or `setPaintProperty` cost a 100 to 180 ms task. `getStyle()` and `getSource()` now keep a GeoJSON source's `data` object by reference (as `setGeoJsonSourceData` does: treat it as immutable) and copy the rest.
- 8f51fd1: Adding the first imagery layer of a kind (a map style over raster imagery, for example) no longer compiles the terrain's
  shader in the frame: the terrain's layer shader no longer reads three's screen size uniform, whose place in the shared
  render uniforms changed from build to build, so the tiles now reuse the shader the terrain compiled ahead of time.
- 7b64eb7: Map style tiles reach the GPU without main-thread work on their vertices: shape and draped text positions are used as the worker sends them (two components, read as vec3 with z = 0 by the shader) instead of being padded to three on the main thread, and tile meshes carry their bounds instead of three computing them from every vertex to sort them. With dense data (100,000 points), a batch of tiles took 80 to 230 ms on the main thread for this.

## 0.1.0-alpha.7

### Minor Changes

- 2e8864c: The atmosphere's multiple scattering now defaults to Hillaire's table (`AtmosphereParameters.multipleScattering: 'approximated'`), as Unreal's sky does: a first generation of the lookup textures takes 2 to 3 s on a desktop GPU instead of 8 to 9 s. The sky's luminance is within about a percent of before by day and at sunset, about a fifth brighter in deep twilight, and the skylight on the ground is a little bluer (blue +5 to 7% by day), tinting distant haze by a few levels. `AtmosphereParameters.create({ multipleScattering: 'iterated' })` keeps Bruneton's orders, and its textures cached before still load. The playground's `?approximated` switch became `?iterated`.
- c0048bd: The atmosphere's lookup textures can be precomputed, opt-in: `atmosphere.exportTextures()` writes them to one file (about 8.5 MB, half-float scattering) and `<Atmosphere precomputedTextures="/atmosphere.bin">` (or `new Atmosphere({ precomputedTextures })`, a URL or the bytes) loads it on first visits instead of generating them. A file serves only the parameters and library version it was made with; otherwise the textures generate as before, with a warning. `encodeAtmosphereTextures` and `decodeAtmosphereTextures` are exported, and `atmosphere.loadedFromPrecomputed` tells whether the file was used.
- c03a8ef: An opt-in stand-in sky for the seconds before the atmosphere's lookup textures are ready: `<Atmosphere standInSky>` (or `new Atmosphere({ standInSky: true })`) draws an approximate sky and haze from the first frame, computed on the CPU in a few milliseconds, then fades it and the terrain's lighting into the real ones. `Atmosphere.update` now returns true while that fade runs. `StandInSky` and `STAND_IN_SKY_FADE_MILLISECONDS` are exported.
- 2cd7eeb: Baked atmosphere textures are about a third of the size: `atmosphere.exportTextures()` now writes a version 2 file, about 3 MB instead of 8.7 MB. The scattering is predicted from its neighbours and split into byte planes (lossless), then gzipped. Serve it as it is (`atmosphere.bin.gz`). `precomputedTextures` decompresses it, or the browser does when the server adds `Content-Encoding: gzip`. Version 1 files still load. New exports: `readAtmosphereTextureFile` (decompress and decode), `gzipAtmosphereTextures` and `isGzipped`.
- 80ac933: Shaders can compile in the background: `compileInBackground(material)` marks a material whose GPU pipeline the renderer creates asynchronously (WebGPU's `createRenderPipelineAsync`, or WebGL 2's `KHR_parallel_shader_compile` where the browser has it), skipping its draws until it is ready instead of freezing the frame while the driver compiles it; `onReady` is called once it is. The earth turns it on for its renderer in `update` (`enableBackgroundCompilation` for renderers drawn without an earth). The clouds use it for their render pass, the largest shader of the frame: the layer appears once it has compiled (with a frame requested), the map keeps moving meanwhile, and `quality: 'auto'` measures frames only once the clouds draw.
- 2172a82: `EarthViewControls` drives a `CameraController` on the globe and another on the flat map, so an app can bring its own (first-person, drone, game): `new EarthViewControls(earth, { globe: controller })`. Two-finger touch, the keyboard, box zoom, cooperative gestures and the map's accessibility keep working over any controller. The defaults are the new `GlobeController` and `FlatMapController` (`maximumTiltRadians`, `minimumHeightMeters`, `damping`, `doubleClickZoom`), which replace the 3DTilesRenderer controls that `controls.globe` and `controls.flatMap` used to be; `EarthViewControls.maximumGlobeTiltRadians` is now `controls.globe.maximumTiltRadians`. Mouse drags on the globe now stop at the same 80° tilt as touch and the keyboard (81° before).
- d6b46cd: The camera controls are our own: `GlobeController` and `FlatMapController` no longer wrap 3DTilesRenderer's
  `GlobeControls` and `EnvironmentControls`. A drag keeps the grabbed point under the pointer, the right button (or
  `Ctrl` + drag, and `Shift` + drag with box zoom off) turns about the point under the pointer, the wheel and a double click
  zoom to the pointer, and a drag let go while moving flings on (`dampingFactor`, 0.15). The camera stays above the
  terrain without a raycast per frame. Both extend the new `PointerCameraController`, which an app can extend for a
  surface of its own.

  What changes for apps:

  - The vanilla `EarthControls` and `FlatMapControls` classes are removed. Use `new EarthViewControls(earth)`, then
    `setCamera(camera)` and `attach(element)`. The React `<EarthControls>` keeps its props, with the new feel.
  - `Ctrl` + left drag now turns the view (it panned before).
  - Damping is on by default for vanilla `EarthViewControls` too (`GlobeControls` had it off): set
    `controls.enableDamping = false` for no fling.
  - The pointer meets the terrain and the ellipsoid only, where `GlobeControls` raycast every mesh under the `Earth`. List
    the app's own models in `controls.globe.pickableObjects` (and `controls.flatMap.pickableObjects`) for presses, turns
    and zooms to land on them.

- 4843014: The stand-in sky is now on by default: `<Atmosphere>` and `new Atmosphere()` draw an approximate sky and haze from the first frame while the lookup textures load, then fade into the real sky. Pass `standInSky={false}` (or `new Atmosphere({ standInSky: false })`) to show the scene unhazed over the canvas's clear colour until the textures are ready, as before.
- c72c9ad: Terrain tiles no longer freeze the page while their first shader compiles (the atmosphere's light and the clouds' shadows make it large): it compiles in the background, and the first tiles appear once it is ready, as they wait for their imagery. Once a tile is drawn, a change of shader compiles at once as before, so tiles on screen never disappear. `compileInBackground(material, options)` now takes `{ onReady, onlyBeforeFirstDraw }` (`true`, or a `BackgroundCompilationGroup` shared by materials such as a terrain's tiles) in place of a bare `onReady`. The earth counts as loading (no `load` or `idle` event) while a shader compiles in the background (`backgroundCompilationsPending`, `onBackgroundCompilationSettled`).
- 6c63407: `RasterDemSource` takes `seafloorMaximumZoom`: with `flattenBelowSeaLevel`, a tile deeper than that zoom keeps the seafloor of its ancestor there in `terrainElevationMeters` wherever it holds only sea level. Terrarium on AWS stops holding the seafloor past zoom 10 near most coasts, so `seafloorMaximumZoom={10}` keeps `@earthkit/water`'s shallows from turning to deep water as the camera comes close. The water skill says so.
- e6c2e55: `useEarthLoaded()` tells React components when the first view has finished loading (terrain and imagery, the atmosphere, the plugins' own loading, the shaders compiling in the background): false, then true. `useEarthLoaded({ suspend: true })` suspends the component until then, for a `<Suspense>` placed inside `<Earth>`. In vanilla, `earth.whenLoaded()` resolves on the `load` event, at once after it, with the same promise every call.

### Patch Changes

- be354e9: The sky no longer computes the stars where they cannot show: by day, in a bright sky, and with `starIntensity` 0, each sky pixel now skips the stars' hashes and lookups. The night sky looks the same.
- c293b4d: The atmosphere updates its camera uniforms once per render instead of three times, and allocates nothing per frame for the aerial perspective volume. The skylight read-back now restores the renderer's render target, cube face and mip level right after its pass, and no longer resets a render target the app set while the read-back was pending.
- 8e0d1bb: Low visibility no longer whites out the sky and the ground: the approximated multiple-scattering table integrates each step's scattering from its transmittance instead of sampling it, which overshot by tens of kilometres per step in thick haze (`fromVisibility` under about 20 km). The lookup textures generate again (`ATMOSPHERE_PRECOMPUTE_VERSION` 3) and the baked ones are re-baked.
- f82bb0d: `compileInBackground`'s `onReady` waits for the pipeline the object draws with now: a pipeline replaced while it compiled (a change of shader) or a failed compile no longer calls it early.
- 5c2d714: The frame's main composite (aerial perspective, sky, clouds and the render passes before FXAA, the largest shader of the frame) compiles in the background when the atmosphere or the render passes change (a weather's rain starting, an effect added): the page no longer stalls for half a second or more on an integrated GPU. Meanwhile the previous output stays on screen. The first build still compiles at once, so the sky (or the stand-in sky) shows from the first frame.
- f362461: Fix `fitBounds` and `cameraForBounds` copying a camera's child objects into their scratch camera on every call, which grew it without end for a camera that has children.
- 670ff39: Each frame of `Earth.update` does less work: the camera's view is read once, `project` and markers reuse their scratch objects, and the terrain's symbol and building updates loop in place instead of through generators.
- c203f2a: Fix `Imagery` leaking its overlays (a map style's worker) when it is constructed with an invalid `screenClip`: the clip is now checked before any overlay is created.
- b7e21b7: Fix `VideoSource` cancelling an unrelated animation frame callback when its layer is removed: it now cancels only the kind of callback it scheduled.
- 0dd153c: `Terrain.dispose` can be called again safely: unmounting `<Earth>` no longer disposes its terrain's tiles twice (once by the earth, once by `<Terrain>`).
- 8bda1cb: Buildings tessellate about three times faster: their vertices and indices are written straight into typed arrays instead of plain arrays copied at the end.
- 6e80ee9: Fix `removeAll` in a GeoJSON source update throwing a RangeError for a very large number of features (about 150,000 and more).
- 606186f: No more black line along the horizon when the camera is below the ellipsoid (over a basin under sea level): the sky between the horizontal and the real horizon now shows as sky.
- 6d29f75: A material whose `roughnessNode` is a constant of 0.6 or more leaves the sky's mirror reflection out of its shader, and with it the clouds' lookup. The default terrain and building materials now use `roughnessNode = float(1)`: with `@earthkit/clouds` on, the terrain's fragment shader drops from 95 KB to 33 KB of WGSL, compiling faster and running lighter, with the same picture.
- 9bbeb16: The Web Mercator helpers (longitude wrapping, latitude to map y, tile row to latitude) now live once in an internal module (not exported) and are shared by the main thread and the workers instead of being copied. Results are bit-for-bit the same.
- 20c39fe: Fix the sky failing to compile when the air has no haze (for example `AtmosphereParameters.fromVisibility(300_000)`): the single Mie scattering extrapolation wrote a non-finite constant into the shader.
- bb4dac4: The plugin registries share two internal functions for adding a listener and notifying the listeners instead of seven copies of the same code. Each registry's `listeners` stays a protected `Set`. Behaviour and error messages are unchanged.
- d44ca32: The React `<Marker>`, `<Popup>`, `<Earth>` and `<EarthControls>` share small internal hooks for the class name, the parent element and the pointer element instead of repeating them. Behaviour is unchanged.
- 4ccc353: New in `@earthkit/globe`: allocation-free geodesy helpers on plain numbers, `greatCircleDistanceMeters`, `EARTH_MEAN_RADIUS_METERS`, `geodeticToEarthCentered`, `earthCenteredToGeodetic` (with `GeodeticRadians`), `meridianRadiusOfCurvatureMeters` and `primeVerticalRadiusOfCurvatureMeters`. Draw, geocoder, water and boats now use them instead of their own copies, with the same results (positions differ only in the last floating-point digits, well under a micrometre).
- bf16202: Stop disposing three's shared full-screen quad geometry when the atmosphere's lookup textures are disposed, which re-uploaded the buffers of every full-screen pass, and dispose the textures' placeholder material.
- b484461: The sky from the cache or a precomputed file (`@earthkit/baked-atmosphere`) is ready sooner: its textures upload in one frame instead of being paced over several (about 400 ms of waiting on an integrated GPU), and checking a loaded file takes about 6 ms instead of about 60.
- 99e35c8: Dragging a weather slider no longer freezes the page. `EarthRenderPipeline` keeps what it built when a pass is added or removed (rain or lightning starting) and builds again only the steps after it, so the clouds' and the aerial perspective's shaders are not compiled again. The sea computes a new wind's 256² spectrum once a frame however often it is set, three times faster, reuses what a new direction leaves as it was, writes only the cells that hold waves and uploads the waves' wavenumbers only when the water changes, and skips a sea state that did not change. `WaveField.writeSpectrum` takes the spectrum array only, and `writeWaves` the waves'.
- 5ff7d52: Labels facing the viewer build about three to four times faster in the worker: their glyph and icon vertices and indices are written straight into typed arrays instead of plain arrays copied at the end.
- 440e33d: A terrain shading registered or removed once the tiles are on screen (adding `<Water>`, a terrain style, a plugin) no longer freezes the page while every tile recompiles: the new shader compiles in the background on an invisible stand-in, and the tiles keep their shader until it is ready, then take it over.
- e31b0af: Documents that `<Terrain>` rebuilds and reloads its tiles when `createMaterial` (or `fade` and its other construction props) changes, so `createMaterial` should be stable; no behaviour changes.
- 8274ce2: Tile selection, terrain height sampling, the flat map's draw hooks and the plugin frame loop allocate less each frame, with no change in behaviour.
- 760df59: Custom vector layer geometry reuses the shared position padding, and GeoJSON tiles build each feature object once instead of once per style layer.
- 0d47451: Buildings (`fill-extrusion`) build about a fifth faster in the worker, and two fixes: a building's point cut at a fractional place by the tile edge no longer takes another point's position, and an outer ring with no area drops its holes instead of building a hole as the building.
- e62ac71: Buildings and screen-space labels allocate less each frame: the label collision grid, label projection and extrusion draw state no longer create temporary arrays and closures, and buildings skip refilling their ground heights when a retry found no new terrain.
- ebf9020: Vector tiles lay out their labels and lines with less work in the worker: labels along lines find each glyph's place by binary search, and the text, symbol and line meshes are filled without temporary arrays. The output is unchanged.
- 7fc4e54: Vector tiles process faster in the worker: style property lookups no longer build a string per evaluation, tiles drawn with screen-facing symbols skip symbol layers they never use, and line options are evaluated once per feature instead of once per ring.
- 4ef61ed: Zooming out with the mouse wheel or a trackpad near the ground no longer tilts the camera: the globe controls turned it towards looking straight down on each step (about 2° to 12° over three wheel steps on a tilted view, more with the pointer towards the horizon). A zoom-out step now raises the camera by the share a zoom-in step takes and keeps the ground under the pointer, so heading and pitch hold. With the pointer close to the horizon, where the ground can no longer stay under it, the camera rises straight up. Above 600 km, and from the whole globe, zooming out is unchanged.

## 0.1.0-alpha.6

## 0.1.0-alpha.5

## 0.1.0-alpha.4

## 0.1.0-alpha.3

### Minor Changes

- 8a4b179: New shared shader helpers for render passes, the same ones the atmosphere, the translucent pass and `@earthkit/clouds` now use: `createScreenCameraNodes(camera)` (the scene camera's matrices and clip planes as uniforms), `screenViewDirection` and `viewToWorldDirection` (the ray through a pixel), `viewZFromDepth` (the depth buffer read in the renderer's depth mode, the counterpart of `depthFromViewZ`), `interleavedGradientNoise` and `henyeyGreenstein`. Rendering is unchanged.
- 9c492cb: Rain, snow and fog in `@earthkit/weather`. New settings `precipitation`, `precipitationMillimetersPerHour` and
  `fogVisibilityMeters` / `fogAltitudeMeters` / `fogScaleHeightMeters`, new `rain`, `snow` and `foggy` presets (the storm
  now rains), `drivePrecipitation` and `driveHeightFog`, and `useWeather` returns `precipitation` and `heightFog`. The new
  `Precipitation` screen effect (`@earthkit/weather/effects`, `<Precipitation>` in `@earthkit/weather/effects/react`) draws
  the rain or snow around the camera; it needs `@earthkit/postprocessing`, an optional peer.

  `@earthkit/postprocessing`: `ScreenEffect.wantsPass()` drops the pass while an effect has nothing to draw, and
  `useScreenEffect` is exported for components around effects of other packages.

  `@earthkit/globe`: `getHeightAboveEllipsoidMeters` and `getEastNorthUpAxes`, CPU helpers for effects around the camera.
  `@earthkit/clouds` uses the first instead of its own copy.

### Patch Changes

- fa8947d: Zooming no longer lags: the camera reads the terrain under the screen centre once per camera position instead of once per reader (the scale bar, the compass, the limits and the app's `getView` asked again each frame, each a raycast through the tiles), and on the flat map it reads the relief from the tiles' meshes instead of three raycasts per read.

## 0.1.0-alpha.2

## 0.1.0-alpha.1

### Minor Changes

- 8ab4f0a: `usePerformanceSample()` returns frame rate, frame times, GPU time, draw calls and memory as React state a few times a second, for an app's own performance panel; `usePerformanceMonitor()` returns the frame-loop-fed `PerformanceMonitor` without re-rendering.
- c0c51fb: `MapStyleSource.querySourceFeatures` reads any place: with `bounds` (and an optional `zoom`), it reads the source's tiles there, fetching those not loaded, rather than only the tiles drawn now, so any place of a vector, PMTiles or GeoJSON source can be queried, for data such as forests to scatter trees in. A tile that fails to load no longer fails the whole query. `createFeatureFilter` compiles a MapLibre filter expression into a test for the app's own GeoJSON features.

## 0.1.0-alpha.0

### Minor Changes

- c2a8479: New, opt-in: the haze on geometry within 256 km can come from a small precomputed volume (32 × 32 cells across the screen, 32 depth slices, refilled once per frame, after Hillaire 2020) instead of evaluating the atmosphere model for every pixel, within about 1/255 of the exact lookup on average. Turn it on with `aerialPerspectiveVolume` on `Atmosphere` and `<Atmosphere>`, or per pass with the `volume` option of `createAerialPerspective`. Also new: `AerialPerspectiveVolume` and `AtmosphereContext.getAerialPerspectiveVolume`.
- bc0833e: New `AtmosphereParameters.fromAerosol(type, visibilityMeters?, overrides?)`: haze from a measured aerosol type (`continentalClean`, `continentalAverage`, `urban`, `maritimeClean`, `desert`, after the OPAC climatology), each with its own absorption, phase asymmetry, colour (Ångström exponent), scale height and typical visibility. Urban haze greys and darkens the horizon, maritime haze is bright and nearly white, desert dust yellowish. New: `AEROSOL_TYPES`, `AerosolType`, `AerosolProperties`, and `getCornetteShanksAsymmetry` and `getCornetteShanksMeanCosine` to convert a measured asymmetry to `miePhaseAsymmetry`.
- d0921b3: Airglow: the upper air's faint light behind the stars, at a dark site's measured zenith brightness (about 22.3 V mag/arcsec²), brightening towards the horizon (van Rhijn, with Krisciunas & Schaefer's extinction) and, from orbit, a thin band along the night side's limb, fading out by day, so a moonless sky is no longer a void. `stars.airglowIntensity` (1 by default, 0 off), `Atmosphere.airglowIntensity` at run time, and `getAirglowPathKilometers` for the shell geometry on the CPU.
- f8e62bd: Faster first load, opt-in: `AtmosphereParameters.multipleScattering: 'approximated'` precomputes the light scattered more than once with Hillaire's (2020) multiple-scattering table, folded into the single-scattering pass, instead of Bruneton's iterated orders. The first generation takes about a sixth of the time (21 s to 3.6 s on SwiftShader), with the sky's luminance +0.5% at noon and +0.7% at sunset on average (1.6% and 3.2% at the 95th percentile), about a fifth brighter in deep twilight. The default, `'iterated'`, generates exactly the same textures as before; the iterated orders' scattering-density texture is now only allocated when they run.
- 066fdeb: The render pipeline dithers its output while an atmosphere is composited, so dusk and deep blue skies no longer band. Turn it off with `<Atmosphere dithering={false} />` or `EarthRenderPipeline`'s `dithering` option.
- 48b52e6: Height fog: `<Atmosphere heightFog={{ visibilityMeters, altitudeMeters, scaleHeightMeters }}>` (and `new Atmosphere({ heightFog })`, `atmosphere.heightFog.set(...)`) adds exponential fog that pools in valleys and over the sea, lit by the atmosphere's sun, sky and moonlight: white by day, orange at sunset, dark under the Moon, glowing towards the sun. Off by default, changeable at run time without recompiling. New: `HeightFog`, `HeightFogOptions`, `FOG_PHASE_ASYMMETRY`.
- f492cee: `AtmosphereParameters.higherOrderScatteringDensityAngularSamples` samples fewer directions for the third and higher scattering orders, for a faster first generation of the lookup textures: 6 is about 13% faster with the scattering 0.4% off on average, 4 about 18% faster and 1.1% off. Left unset (the default), it follows `scatteringDensityAngularSamples`, so the textures and their cache keys stay as they were.
- 6989bbb: Light shafts: `<Atmosphere lightShafts>` (`new Atmosphere({ lightShafts: true })`, or `createAerialPerspective(..., { lightShafts })`) lets the sun shadows (`earth.sunShadows`, the clouds of `@earthkit/clouds`) shade the haze as well as the ground: shafts of light converging on the sun under broken clouds, darker haze under an overcast. Off by default: twelve shadow reads per pixel, for desktop GPUs.
- b492e41: The Moon now lights the night: the moonlit sky, the haze and the ground (from the Moon's direction, with its glint on water), scaled by its phase and drawn as a dark-adapted eye sees it once the sun is well below the horizon. By day it is left out with its lookups. New: `moonlightIntensity` on `Atmosphere` and `<Atmosphere>`, `moon` in the shader illuminance (`getSunAndSkyIlluminanceNode`), `NightSky.moonDirection`, `NightSky.moonlight`, `NightSky.updateAdaptation` and `getMoonlightShare`. `Atmosphere.update` now uses its camera, to adapt the moonlight to the sun's elevation there.
- 9c38bf6: The sky now holds the Moon and stars. The Moon is placed by a low-precision ephemeris (seen from the camera, with its phase) at its physical brightness; stars are procedural by default, drawn as a dark-adapted eye sees them, and fade out as the sky brightens. New: the `stars` option of `Atmosphere` and `<Atmosphere>` (`starIntensity`, and `starMap` for an equirectangular star map instead), `Atmosphere.starIntensity`, `NightSky`, and the lunar ephemeris (`getMoonPositionECEF`, `getMoonPositionECI`, `getMoonEclipticCoordinates`, `getMoonIlluminatedFraction`, `MOON_RADIUS_KILOMETERS`).
- e45e667: The atmosphere's light now reflects the sky in glossy materials: below roughness 0.6 a surface mirrors the sky's
  radiance along its reflected direction (through the lighting model's indirect specular term, so Fresnel applies), and
  rougher surfaces get the even sky. A smooth sea turns blue overhead and pale towards the horizon. Matte materials skip
  the lookup; they gain only their small, previously missing specular share of the skylight. New:
  `AtmosphereContext.getSkyRadiance` for the sky's light along any direction from a point.
- 1b839a3: The sun's disk is drawn with limb darkening (darker and redder towards its edge, Hestroffer and Magnan's fit at each channel's wavelength, with the disk's total light unchanged), and atmospheric refraction lifts the sun, the Moon and the stars near the horizon (Bennett's formula, about 0.57° at the horizon, an approximation for observers near the ground), so the setting sun flattens and sets a few minutes later. New: `getRefractionRadians` and `removeRefraction`.
- ae2ba10: Overcast lighting: `atmosphere.sunOcclusion` (and `<Atmosphere sunOcclusion>`), 0 clear to 1 an unbroken overcast. The covered share of the sky shows the deck's underside, the haze and the sky reflections take the deck's light, the skylight on surfaces (GPU and `getSunAndSkyIlluminance` on the CPU) drops to the deck's diffuse light, and the sun's disc, the Moon, the stars and the moonlight fade, so storms no longer look sunlit. The sun's direct light on surfaces stays with the sun shadows. A camera above `atmosphere.overcastTopMeters` (default 8000) sees the sky clear. New: `OVERCAST_DIFFUSE_TRANSMITTANCE`, `DEFAULT_OVERCAST_TOP_METERS`, `getOvercastSkyIlluminance`, `AtmosphereContext.getOvercastRadiance` and `getSeenOcclusion`, and a `{ overcast: false }` option on `getSunAndSkyIlluminanceNode` for effects above the clouds.
- 108b2a4: Camera helpers: `earth.camera.follow(target)` keeps a moving marker, model or position at the centre (the user can still zoom, turn and tilt; a drag ends it), `earth.camera.orbit(point)` circles a point slowly, and `fitBounds` / `cameraForBounds` now take GeoJSON or a list of positions as well as a box (`geographicBoundsOf` gives that box, across the antimeridian too). Custom controls call `earth.camera.handleUserInput()`.
- bc47c3a: Camera limits: `<Earth cameraLimits>` and `earth.camera.setLimits` hold the camera within a minimum and maximum zoom,
  tilt and a box for the centre of the screen (MapLibre's `minZoom`, `maxZoom`, `minPitch`, `maxPitch`, `maxBounds`).
- e98455a: Sky layers, for clouds in reflections. `@earthkit/globe` adds `context.registerSkyLayer({ name, radiance })` and
  `earth.skyLayers`: materials that reflect the sky, such as a sea, read `earth.skyLayers.radiance({ positionKilometers,
direction })` and compose it over the atmosphere's sky as `sky * a + rgb`. Registering or removing a layer rebuilds the
  renderer's shaders once, so plugins can be added in either order. `@earthkit/clouds` registers its clouds as one
  (`clouds.reflectionRadiance`): the flat layer's shading along the ray, cheap per pixel, with the drawn clouds' coverage,
  wind and light.
- 855ab63: Cloud shadows. `@earthkit/globe` adds sun shadows for plugins: `context.registerSunShadow({ name, transmittance })` (and
  `earth.sunShadows`) dims the atmosphere light's direct sunlight per pixel on every material it shades, terrain, sea and
  models alike. `@earthkit/clouds` uses it to shade the ground under its clouds, offset by the sun's slant and drifting with
  the wind, with a coverage map too. The new `shadows` setting (default true) turns it off.
- 74f8a91: `draw.setSource(geoJsonSource)` (or `new Draw({ source })`) edits a GeoJSON source in place: Draw holds the source's own
  features, with no second copy, writes each change back with `updateData` on release, and hides the feature it edits from
  the source's tiles meanwhile. New `GeoJsonSource.setHiddenFeatureIds`: leaves features out of the tiles while they stay
  in the data, redrawing only around them, with no tiling again. A tap in the select mode now projects only the features
  near it, so selecting stays fast in large data sets.
- 8c6e8ee: First release under the `@earthkit` scope: `react-three-earth` is now `@earthkit/globe` (vanilla at the root,
  React at `@earthkit/globe/react`) and `react-three-earth-draw` is now `@earthkit/draw`.
- 26e6f3a: `GeoJsonSource.updateData` on an unclustered source no longer cuts the whole source again in the tile worker: the
  features changed since the last full cut are cut on their own, in a second index drawn over the first, and the whole
  data is cut again once the changed and removed features pass an eighth of it (and 256). One feature changed in 50,000
  polygons now takes under a millisecond in the worker instead of about 300 ms. Changed features draw above the others
  until the next full cut; with `generateId` they keep their ids, and new ones get ids after the base's.
- 12a1712: `Imagery.screenClip` (and `<Imagery screenClip>`): keep a layer, with a map style's labels and 3D buildings, to one side of a line across the canvas, for split and swipe views. `<Imagery ref>` gives the vanilla layer.
- f2e8e07: CSS hooks renamed from `react-three-earth-*` to `earthkit-*` (classes and CSS variables). The library now finds markers,
  popups and controls by data attributes (`data-earthkit-marker`, `-popup`, `-markers`, `-controls`), so `Controls` has
  no class of its own and `CONTROLS_CLASS_NAME` is replaced by `CONTROLS_ATTRIBUTE`. New `defaultOverlayStyles: false`
  on the Earth (and `<Earth>`) turns off the built-in marker and popup look for apps that bring their own CSS.
- bc47c3a: Map styles draw `fill-translate`, `line-translate` and `circle-translate` (queries follow them), the `fill-sort-key`,
  `line-sort-key` and `circle-sort-key` layout properties, and `line-blur` and `circle-blur`.
- 8fd8955: Terrain shadings: plugins change how the terrain is shaded above the imagery with `context.registerTerrainShading({ name, order, shade })` (or `earth.terrainShadings.register`). Each shading reads the material's colour, roughness, metalness, normal and emission as the shadings before it left them and returns the slots it changes, so a plugin's look composes with `createMaterial`, terrain styles and imagery. Registering or removing one rebuilds the loaded tiles' shaders without reloading them; `earth.inspect().terrainShadings` lists them.
- e09a9b4: Terrain materials can colour the ground by itself: new TSL nodes `terrainElevationMeters`, `terrainSlopeDegrees`,
  `terrainSlopeRadians`, `terrainSlopePercent`, `terrainAspectDegrees`, `terrainAspectRadians` and
  `terrainNormalEastNorthUp`, read from a `terrainSurface` attribute every terrain tile now carries. Imagery blends
  over the `colorNode` a `createMaterial` factory sets instead of replacing it, so a globe with no imagery can have a
  stylised look.
- be1d4d9: `terrainWaterLevelMeters`: a TSL node for the water's surface where `terrainWaterMask` says water, in metres above the
  ellipsoid: the source's sea level for `RasterDemSource`, the terrain's height under a quantized mesh's mask. For
  anything drawn on the water, as the terrain's drawn height is the seafloor's where the source draws it.
- 8a6d2b2: Water on the terrain: `terrainWaterMask`, a TSL node that is 1 on sea and lakes and 0 on land, from the terrain source
  (the quantized-mesh `watermask` extension, now kept instead of dropped, or heights at or below `RasterDemSource`'s new
  `seaLevelMeters`). `RasterDemSource` gains `flattenBelowSeaLevel`, which draws bathymetry (Terrarium) at sea level while
  `terrainElevationMeters` keeps the true depth. `QuantizedMeshSource` gains `waterMask` to skip the mask. Terrain style
  expressions read the mask as `['water']`.
- ce99b6d: The sea reflects the clouds. The atmosphere's light composes the sky layers (`earth.skyLayers`, such as `@earthkit/clouds`) over the sky it mirrors on glossy materials, as `sky * a + rgb`, so `@earthkit/water`'s wave mesh and terrain sea show broken cloud instead of a clear blue: one lookup per glossy pixel, skipped where the mirror ray points into the ground. `AtmosphereLight.skyLayers` is set by the `Earth`, as `sunShadows` is.
- 52c976d: Water: the sea mesh reads the ground under it from a map of the terrain drawn from above (a depth cache), so it draws only over water and at the water's own level, the height of its nearest shore (found by a jump flood on the GPU): lakes below sea level, a terrain whose sea sits on the geoid or over a drawn seafloor, polders and low coasts come out right. Its waves flatten at the shore and, with `depthFromElevation`, calm where they would break in the shallows, with the seafloor showing through. Probes report the water's level and whether the point is on land (`onWater`).

  Globe: `terrain.renderTiles(renderer, camera, target, material, clearColor)` draws the terrain's tiles alone with one node material, for a plugin's own view of the ground; tile meshes sit on `TERRAIN_LAYER`.

- ce8ef3d: Water: under WebGPU the waves are simulated in compute shaders (`WaveComputeField`), at no CPU cost, and draw foam on the crests that break: the Jacobian of the choppy displacement, thresholded so the foam covers the whitecap share (Monahan) and giving way to an even pallor where the waves fade out. WebGL2 keeps the CPU simulation. `WaveField` now writes every cascade into one array texture (`field.texture`, `cascade.slopes`). Globe: `PluginFrame.renderer`, the renderer drawing the frame, for a plugin's own GPU work.
- c406142: New package `@earthkit/water`: a physically based sea as a plugin (`new Water()`, `<Water>` from `@earthkit/water/react`). Wherever the terrain is water, it shades over the imagery and terrain styles: the colour from the water's optics (seawater, phytoplankton and dissolved matter absorption and scattering, from `chlorophyllMilligramsPerCubicMeter` and `salinityPartsPerThousand`), the gloss from the wind after Cox & Munk (so under `<Atmosphere>` the sea mirrors the sky and the glint widens with the wind), whitecaps after Monahan, the seafloor through shallow water (`depthFromElevation`), and a map colour on the flat map. Presets: `map`, `calm`, `breeze`, `open-ocean`, `storm`, `coastal`. Settings update uniforms only.

  `@earthkit/globe` exports `terrainFlatMorph`, 0 on the globe and 1 on the flat map, for terrain shadings that fade to a map colour.

- f0208e1: Water: under WebGPU, a displaced sea mesh near the camera (geometry clipmaps, finest at the camera's feet, morphing between rings, flattening into the terrain's sea at its edge), moved by the waves' height and choppy displacement computed on the GPU (`waveMesh`, default true). Wave probes sample the sea as the mesh draws it, on the GPU with an asynchronous readback, to float a boat (`water.createProbe()`, `useWaveProbe` in React). The waves are seeded (`waveSeed`), and `waveSurface.timeSeconds` can be set to show the same sea on several WebGPU clients.

  Globe: terrain shadings get a `mask` slot (`NodeMaterial.maskNode`), to discard the ground where a plugin draws geometry of its own.

### Patch Changes

- be1177b: Fix an occasional crash in `earth:update` (a bare `Error` from `setRegionVisible`): 3DTilesRenderer's overlay plugin
  can report a tile hidden whose showing it never counted, and its overlay threw. The imagery, map style and draped
  overlays now drop that unmatched hide.
- 2737a70: Export `HEIGHT_OFFSET_ATTRIBUTE`, the name of the terrain tile attribute holding each vertex's height as a vector (what exaggeration scales), for plugins that place objects on the terrain.
- ce82f7e: `Terrain.renderTiles` walks only the terrain's tiles, not the whole scene, so the sea's depth cache no longer pays for every label, building and marker when it refreshes; the water's adaptive quality steps down below 50 frames a second instead of 30.
- 5c3a3e6: Custom vector layer modules load under webpack too: the worker's URL import carries `webpackIgnore`, so webpack (and Next.js with webpack) leaves it to the browser instead of turning it into a context module.
