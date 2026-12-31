# @earthkit/water

## 0.1.0-beta.10

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.9

### Patch Changes

- `computeContourLines` is several times faster on hilly ground, and so are the flow maps of lakes and wide rivers with detailed shores. The lines and the water drawn are the same. ([#537](https://github.com/Romainlg29/earthkit/pull/537))
- The sea's waves take less memory on the page: the buffers only the GPU writes share one array of zeros instead of keeping one each. ([#542](https://github.com/Romainlg29/earthkit/pull/542))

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

- Rivers and lakes: `<InlandWater>` (and the `InlandWater` plugin) draws them on the terrain from GeoJSON or a map style's vector tiles, with water running along each river's line, white water where the bed drops, and `flowAt` to read the current. ([#415](https://github.com/Romainlg29/earthkit/pull/415))
- The sea rests while no water is in view: `Terrain.waterInView` says whether a tile on screen may show water, and `Water` runs no wave simulation and asks for no frame while none does. `Water.pausesOutOfView = false` keeps the waves going, for a mesh of your own that samples `waveSurface`. ([#409](https://github.com/Romainlg29/earthkit/pull/409))

### Patch Changes

- The drawing overlay triangulates a polygon once instead of on every camera move and looks terrain heights up by numbers instead of text; the WebGL2 waves convert to half floats with the browser's own `Float16Array` where it has one; `@earthkit/globe/geodesy` no longer pulls in `3d-tiles-renderer`. ([#409](https://github.com/Romainlg29/earthkit/pull/409))
- New terrain tiles show faster: their flat-map attributes take less than half the time to compute, and tiles sharing a terrain shading (a sea) share its program lookup (0.4 ms down to 0.02 ms per tile). A terrain tile draws with 4 vertex buffers instead of 6. ([#414](https://github.com/Romainlg29/earthkit/pull/414))
- Fixed the sea's wave mesh rising or sinking by its height above sea level next to ground the terrain does not know yet, for water far from sea level (a mountain lake, a sea below the ellipsoid): pale patches showed its underside. ([#414](https://github.com/Romainlg29/earthkit/pull/414))
- The package includes its `CHANGELOG.md`. ([#428](https://github.com/Romainlg29/earthkit/pull/428))

## 0.1.0-beta.0

### Minor Changes

- bf8e76d: Exports by subpath: `@earthkit/globe` keeps the everyday API and the rest moves to `/nodes`, `/rendering`, `/plugin`, `/atmosphere`, `/tiles`, `/vector` and `/geodesy`; `@earthkit/water/physics` and `/nodes`, `@earthkit/draw/geometry`, `@earthkit/boats/hull` and `@earthkit/scatter/placement` hold the rest of the plugin packages' names, and the root no longer re-exports them
- 83c809a: Positions are `[longitudeDegrees, latitudeDegrees]` tuples: `UserLocation.position`, `getSubsolarPoint`, `WaveProbe.setPoints`, `useWaveProbe`, and the `position` of a `WaveBuoyancy` hull and a `WavePressure` pose.
- 2e4e148: Callbacks are read through React 19.2's `useEffectEvent`, so the `react` peer range starts at 19.2 and an inline arrow function reloads nothing: `createWorker`, `transformRequest` and `onStyleImageMissing` on the sources, `<Terrain material>`, and the event handlers of the hooks and components. `createMaterial` is renamed `material` (`Terrain` option and prop, `TerrainStyle.material`); a new `material` function applies to tiles loaded afterwards, so remount `<Terrain key>` to restyle.
- e054485: Breaking: `<Water>` is a provider. It makes the `Water` plugin and `useWater(selector)` reads its state (resolved settings, which parts are on, `quality`, `setQuality`, `instance`) from anywhere under it; `<Boat>` and `useWaveProbe`, `useWaveBuoyancy` and `useWavePressure` read the sea from it, so the `water` prop, the `water` argument and `<Water ref>` are gone. The sea's parts are children, each on while mounted: `WaterWaves`, `WaterWaveMesh` and `WaterSeafloor` replace the `waves`, `waveMesh`, `depthFromElevation` and `seafloorFromShore` props, and `BoatWake` and `BoatSpray` replace `<Boat wake spray>`. `@earthkit/globe` gets `QuantizedMeshWaterMask` in place of `<QuantizedMeshSource waterMask>`; a React `QuantizedMeshSource` no longer reads the water mask unless that child is mounted (vanilla keeps `waterMask: true`), and `useStableValue` and `useStableCallback`, so option objects and worker factories compare by value instead of through `JSON.stringify`. In core, `Water` is a `StatefulPlugin` (`getState`, `subscribe`) with `setFeature`, and `QuantizedMeshSource` has `setWaterMask`.

  Migration: `<Water ref={setWater} preset="calm" depthFromElevation />` and `<Boat water={water} wake spray />` become `<Water preset="calm"><WaterWaves /><WaterWaveMesh /><WaterSeafloor source="elevation" /><Boat><BoatWake /><BoatSpray /></Boat></Water>`; `<QuantizedMeshSource waterMask>` becomes `<QuantizedMeshSource><QuantizedMeshWaterMask /></QuantizedMeshSource>`; `useWaveBuoyancy(water, hull)` becomes `useWaveBuoyancy(hull)` under `<Water>`; `<Boat longitudeDegrees latitudeDegrees>` becomes `<Boat position={[longitudeDegrees, latitudeDegrees]}>` (and `new Boat({ position })`, `boat.setPosition({ position })`).

### Patch Changes

- 28cf92d: Internal refactor for the strict lint rules, no behaviour change (the generated shaders are identical). Changed names:

  - water: `new WaveProbe(surface, mesh, options, onDispose, pool)` → `new WaveProbe(surface, mesh, { capacity, onDispose, pool })` (new type `WaveProbeConstructorOptions`).
  - water: `WaveProbe.update(renderer)` and `WaveProbePool.update(renderer)` take the renderer as optional: `update(renderer?)`.
  - water: `pressureWeight(along, across, halfLengthMeters, halfWidthMeters, arithmetic)` → `pressureWeight(along, across, { halfLengthMeters, halfWidthMeters }, arithmetic)` (new type `PressurePatchExtent`).
  - water/physics: `surfRefractionDirection(here, neighbours, planeStepX, planeStepY, arithmetic)` → `surfRefractionDirection(here, neighbours, { planeStepX, planeStepY }, arithmetic)` (new type `SurfRefractionPlaneStep`).
  - water/physics: `surfRefractionEdgeWave(step, alongGradient, inwardGradient, planeStepAlong, planeStepInward, arithmetic)` → `surfRefractionEdgeWave(step, { along, inward }, { along, inward }, arithmetic)` (new type `SurfRefractionEdgeVector`).
  - water/physics: `surfRefractionEdgeGhosts(step, inwardStep, deepStep, planeStepAlong, planeStepInward, phase, lit)` → `surfRefractionEdgeGhosts({ step, inwardStep }, deepStep, { along, inward }, { phase, lit })` (new types `SurfRefractionEdgeSteps`, `SurfRefractionEdgeGhostValues`).
  - water: `WaveDepthCache.update(renderer, terrain, earth, centre, halfSizeMeters, bathymetry)` → `update(source, centre, halfSizeMeters)` (new type `WaveDepthCacheSource`).
  - water: `WaveMesh.surfSlope(towards, phase, amplitude, wavenumber, lean)` → `surfSlope({ towardsShore, phase, amplitudeMeters, wavenumber, lean })`.
  - water: `WaveSurface`'s shader sampling moved to `sampling` (`WaveSurfaceSampling`, made by the new protected `createSampling()`): `computeWaves` → `sampling.computeWaves(plane, { footprint, mipFootprint, gradients }, depthMeters)`; `sampleFilteredCascade` → `sampling.sampleFilteredCascade(index, plane, mipFootprint, { fade, depthWeight })`; `computeFarWaves`, `sampleDetail`, `foamStreaks`, `foamPattern`, `cascadeCopies`, `sampleCascadeSlope`, `weighted`, `cascadeFade` → `sampling.<same>`.
  - water: `Water`'s shading moved to `shading` (`WaterShading`, made by `createShading()`, which now returns it): `waterRoughness`, `scatteredSunlight`, `sunGlitter`, `undersideLight`, `emissiveLight`, `meshShading`, `seafloorThroughWaves`, `surfZoneBody`, `withBubbles`, `waterBody` → `shading.<same>`; the terrain shading `createShading()` returned → `shading.terrainShading()`.
  - water: `Water`'s sun moved to `sunlight` (`WaterSunlight`): `sunUnderWater`, `causticFocusing`, `directSunShare`, `sunInPlane`, `planeOriginKilometers`, `planeEast`, `planeNorth`, `sunDirection`, `sunIlluminance` → `sunlight.<same>`; `sunThroughClouds` → `sunlight.throughClouds`; `builtSunShadowMap` → `sunlight.builtShadowMap`; `followPlane()` → `sunlight.followPlane(surface)`; `followSunShadowMap(earth)` → `sunlight.followShadowMap(earth, mesh)`; `followSun(earth)` → `sunlight.follow(earth, surface)`; `followSunUnderWater` → `sunlight.followUnderWater`; `sunShadow(plane)` → `sunlight.shadow(plane)`.
  - water: `Water`'s GPU times moved to `gpuTimer` (`WaterGpuTimer`): `gpuTimesValue` → `gpuTimer.times`; `framesSinceGpuTimes`, `gpuTimesPending` → `gpuTimer.framesSinceRead`, `gpuTimer.pending`; `measureGpuTimes(renderer)` → `gpuTimer.measure(renderer)`.
  - boats/hull: `offsetGeographic(longitudeDegrees, latitudeDegrees, headingDegrees, forwardMeters, starboardMeters?)` → `offsetGeographic({ longitudeDegrees, latitudeDegrees, headingDegrees }, forwardMeters, starboardMeters?)` (new type `GeographicHeading`).
  - clouds: `tileUrl(template, zoom, x, y, rows)` → `tileUrl(template, { zoom, x, y }, rows)` (new type `TileCoordinates`).
  - clouds: `Clouds`' uniforms and cloud field moved to `shading` (`CloudShading`, made by the new protected `createShading()`): `mapWindCosine`, `mapWindSine`, `mapWeight`, `coverageTexture`, `inverseRadii`, `inverseSquaredRadii`, `inverseBaseRadii`, `inverseTopRadii`, `thicknessKilometers`, `shadowVisibility`, `shadowsOn`, `coverage`, `weatherCoverage`, `maximumOpticalDepth`, `weatherSizeKilometers`, `cloudSizeKilometers`, `fixedHeaping`, `heapingVaries`, `streaks`, `seedOffset`, `windCosine`, `windSine`, `evolution`, `sunDirection`, `volumeRangeKilometers`, `volumeExtinction`, `powderMean`, `density`, `driftedPoint`, `localCoverage`, `cloudField`, `cloudNoise`, `volumeEnvelope`, `heaping`, `slabSegment`, `farWeight` → `shading.<same>`; `fractalNoise(position, size, footprint, octaves, offset, evolution, persistence, normalizingOctaves)` → `shading.fractalNoise(position, size, footprint, { octaves, offset, evolution, persistence, normalizingOctaves })`; `weatherAlongRay` and `heapingAlongRay(camera, direction, start, end, pixelPerKilometer)` → `shading.<same>({ cameraKilometers, direction, start, end, pixelPerKilometer })`; `alongRay(..., sample)` → `shading.alongRay(span, sample)`.
  - clouds: `light(atmosphere, point, up, direction, opticalDepth, viewOpticalDepth, alpha, fromAbove, visibility)` → `lighting.light(atmosphere, { point, up, direction, opticalDepth, viewOpticalDepth, alpha, fromAbove, visibility })` (`CloudLighting`, made by the new protected `createLighting()`); `sunTransmittance` → `lighting.sunTransmittance`.
  - clouds: `marchThickness(view, direction, start, farJitter, scene, pixelPerKilometer, thicknessPixels, maximumSteps, hit)` → `march.marchThickness(view, { direction, startKilometers, farJitter, sceneKilometers, pixelPerKilometer, thicknessPixels, maximumSteps }, hit)`; `marchVolume(view, direction, enter, leave, pixelPerKilometer, atmosphere, maximumSteps, jitter, volume)` → `march.marchVolume(view, { direction, enter, leave, pixelPerKilometer, atmosphere, maximumSteps, jitter }, volume)` (`CloudMarch`, made by the new protected `createMarch()`).
  - clouds: `build(inputs)` → `pass.build(inputs)` (`CloudPass`).
  - clouds: `CloudCoverageMap`'s error for a bad `tiles.url` now gives `"<your tile server>/clouds/{z}/{x}/{y}.png"` as its example instead of an example.com address.

- 1fcb046: `<EarthProvider>` sits outside `<Canvas>`, owns the vanilla `Earth` and takes its settings (`initialView`, `view`, `viewTransitionSeconds`, `date`, `cameraLimits`, `plugins`), so a panel next to the canvas reads the same map as the components inside it (`useEarth`, `useEarthView`, `useEarthEvent`). `<Earth>` now only connects that instance to the canvas's renderer and frame loop (`renderPipeline` stays on it) and throws `<Earth> must sit inside <EarthProvider>` without one: wrap every `<Canvas>` in `<EarthProvider>` and move the props above onto it. Each provider is its own map, so several fit on one page.
- 3b72275: First beta: every `@earthkit` package moves from the `alpha` to the `beta` dist-tag (`npm i @earthkit/globe@beta`). The
  APIs may still change before 1.0.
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

- 284821b: Every React component now makes its vanilla instance once per mount with the new `useInstance(create, dependencies)` hook (exported from `@earthkit/globe/react`, for your own components and plugins too), which disposes it on unmount and keeps one live instance through StrictMode's double mount, so `<Earth>`, `<Atmosphere>`, `<Water>`, `<Marker>`, `<Popup>` and the headless controls no longer leak or dispose early. `<Terrain>` and `<Imagery>` build in the commit that mounts their sources, without an extra render, and changing `<Earth initialView>` after mount now warns in development and says to remount with a `key`.
- 6d52597: Every export has JSDoc with an `@example` that is typechecked against the source.
- f692118: The packages now build for ES2024, and the code follows a strict type-aware lint with no change in behaviour.
- ea72287: Breaking: plugins install through providers. `<EarthProvider plugins>` and `usePlugin` are removed; `createPluginStore` (with `StatefulPlugin`) makes a plugin's provider and selector hook, and `useInstallPlugin` is what a plugin package's own components use. `@earthkit/draw` gets `DrawProvider` and `useDraw(selector)` (state, actions and `instance` in one store, like `useEarth`) and `@earthkit/measure` gets `MeasureProvider` and `useMeasure(selector)`; `useDrawState`, `useMeasureState` are removed, and `useDrawEvent` and `useElevationProfile` read the provider instead of taking an instance.

  Migration: replace `<EarthProvider plugins={[draw]}>` and `useDrawState(draw)` with `<DrawProvider>` inside `<EarthProvider>` and `useDraw(state => state)` (`const [mode, setMode] = useDraw(s => [s.mode, s.setMode])`); `useDraw()` is the `Draw`. Likewise for `Measure`. For any other plugin, `createPluginStore({ name, create })`.

- 3eadae3: Sun shadows (`registerSunShadow`, such as the clouds') are drawn into a cached shadow texture around the camera,
  `atmosphere.context.sunShadowMap`, which every lit material and the light shafts read. Adding or removing a shadow no longer
  recompiles every lit shader: only the map's own pass compiles, in the background, so it no longer freezes the page. New `topAltitudeMeters` on a sun shadow: points above it are sunlit (the clouds give their
  layer's height). Removed: `AtmosphereLight.sunShadows` and the `sunShadows` option of `AerialPerspectiveNode`, which
  now read the map.

## 0.1.0-alpha.7

### Minor Changes

- f82bb0d: The sea's shaders compile in the background instead of stalling the GPU on the frame the waves start (under WebGPU, its dozens of compute shaders and the wave mesh's large shader were all compiled at once). The CPU's waves draw on the terrain while the GPU simulation compiles, the terrain's sea stands in until the wave mesh's shader is ready, and the depth cache, the surf, wakes and probes start once theirs are. The earth counts them as loading (`earth.whenLoaded()`). `WaveInteraction.compileAsync(renderer)` compiles the wakes' shaders ahead of a first pressure.

### Patch Changes

- 157fbe9: Boats and wave probes no longer allocate or re-upload unchanged data every frame: a still hull skips resampling its corners, probes update in place, the wake's pressure buffer sends only the pressures in use, and an idle boat's spray uploads nothing.
- 4ccc353: New in `@earthkit/globe`: allocation-free geodesy helpers on plain numbers, `greatCircleDistanceMeters`, `EARTH_MEAN_RADIUS_METERS`, `geodeticToEarthCentered`, `earthCenteredToGeodetic` (with `GeodeticRadians`), `meridianRadiusOfCurvatureMeters` and `primeVerticalRadiusOfCurvatureMeters`. Draw, geocoder, water and boats now use them instead of their own copies, with the same results (positions differ only in the last floating-point digits, well under a micrometre).
- 99e35c8: Dragging a weather slider no longer freezes the page. `EarthRenderPipeline` keeps what it built when a pass is added or removed (rain or lightning starting) and builds again only the steps after it, so the clouds' and the aerial perspective's shaders are not compiled again. The sea computes a new wind's 256² spectrum once a frame however often it is set, three times faster, reuses what a new direction leaves as it was, writes only the cells that hold waves and uploads the waves' wavenumbers only when the water changes, and skips a sea state that did not change. `WaveField.writeSpectrum` takes the spectrum array only, and `writeWaves` the waves'.
- 6c63407: `RasterDemSource` takes `seafloorMaximumZoom`: with `flattenBelowSeaLevel`, a tile deeper than that zoom keeps the seafloor of its ancestor there in `terrainElevationMeters` wherever it holds only sea level. Terrarium on AWS stops holding the seafloor past zoom 10 near most coasts, so `seafloorMaximumZoom={10}` keeps `@earthkit/water`'s shallows from turning to deep water as the camera comes close. The water skill says so.
- 03a397c: The wave mesh's depth cache draws the terrain with shaders that now compile in the background too: the cache is drawn again once they are ready, and the mesh shows after them, so no part of the sea compiles a shader on the frame it first draws.
- fd85189: A new sea state (wind, fetch, swell, a preset) is about 2.5 times faster to apply: the waves' spectrum is built only over each cascade's band, from wavenumbers, directions and dispersion computed once, with the same results (to rounding). About 27 ms instead of 67 ms on a desktop for the GPU's 256-texel simulation, on the main thread at every change and when the GPU waves start.
- 9f626ec: The wave probes of one sea (and so every buoyancy and boat on it) share one compute dispatch and one GPU read-back a frame, instead of one each. `WaveProbePool`, `WaveProbeSlots` and `WaveProbePoolMember` are now exported; `WaveProbe`'s protected `targets`, `readings`, `kernel` and `pending` moved to its `pool` (a `WaveProbePool`).

## 0.1.0-alpha.6

### Patch Changes

- a7a1b3b: Smoother wakes: the interactive waves' texture is read filtered even by shaders built before the first wake (their
  placeholder was nearest, which drew the wakes in 1.5 m squares); they damp the waves too short for their grid (`shortWaveKept`), which piled up by the
  hulls as squares of foam and facets, and are read through a cubic B-spline instead of bilinearly, so the wakes and their
  foam stay round up close.

## 0.1.0-alpha.5

### Patch Changes

- 084d105: The sea no longer shows its wave tiles as a grid from above: each cascade but the smallest is read twice, as itself
  and as a copy `WAVE_TILE_VARIATION_SCALE` times larger and shifted, mixed by a slow noise (`tileVariationWeights`), so no
  two tiles look alike. The wave height stays the sea state's; where the copy shows, its slopes are a little gentler and
  the roughness takes the rest. The wave mesh, probes and caustics read the same mixed sea.

## 0.1.0-alpha.4

### Minor Changes

- 9e545fe: Wakes: `water.createWavePressure()` (React `useWavePressure`) presses on the sea like a hull and makes the waves a moving
  boat makes, from an exact FFT solver of deep-water waves (Tessendorf's eWave) on a square near the camera. The Kelvin
  pattern, its narrowing at speed, turns and crossing wakes come out of the physics; the wave mesh draws them with their
  foam, and probes and buoyancy feel them. The wind waves' GPU transform is now a shared `fourierPass`.

### Patch Changes

- e4ce330: `WaveProbe.setPoints` keeps a point's last reading when it moved under `WAVE_PROBE_KEPT_READING_METERS` (10 m), so a probe or a `WaveBuoyancy` that moves every frame (a boat under way) reads the sea; farther moves and a new number of points still start afresh. A `WavePressure` at 0 Pa with no foam takes no slot and keeps the interactive waves asleep.

## 0.1.0-alpha.3

## 0.1.0-alpha.2

### Patch Changes

- 8af833c: The shallows only the wave mesh draws (the seafloor from the shore's slope or the bathymetry, and the surf) fade in as the camera comes down from 1500 m to 1000 m, eased over a fraction of a second, instead of appearing all at once when the mesh turns on.

## 0.1.0-alpha.1

## 0.1.0-alpha.0

### Minor Changes

- 22e6e50: Water: a `'minimal'` quality level for devices without a GPU (64 texels simulated every third frame, no wave mesh), picked by `quality: 'auto'` when the first frame shows a software renderer (`isSoftwareRenderer`: SwiftShader, llvmpipe, Microsoft's Basic Render Driver, a fallback adapter). New `adaptiveQuality` option (default true): while frames average slower than 30 a second for 2 s, the quality steps down a level (high, low, minimal) and the console says so. `water.quality` now reports the level drawn now, `water.setQuality(level)` changes it at run time, and `WaveSurface.setLevel` changes the simulation's size, pace and detail.
- cf4785c: The seafloor's depth can come from elevation tiles of its own (`bathymetry`, a `RasterDemSource`'s options; off by default): loaded only near the camera while the wave mesh shows, they give the seafloor's colour, the surf and the waves' breaking their depth there, ahead of the terrain's depth and the slope from the shore. New exports: `WaveBathymetry`, `WaterBathymetry`.
- 4dc729f: Water: four-point buoyancy. `water.createBuoyancy(hull)` (React: `useWaveBuoyancy`) floats a hull of `lengthMeters` by `beamMeters` at a heading on four probes at its corners and gives its `heightMeters`, `pitchRadians` and `rollRadians`, followed with a lag of `responseSeconds` (`WAVE_BUOYANCY_RESPONSE_SECONDS`, 0.35 s) so it rides the swell rather than every ripple; `draftMeters` sinks it to its waterline. `hullCorners` gives the corners.
- 419f962: The seafloor seen through the shallows on the wave mesh is refracted by the waves (Snell, one step of depth × tan of the refracted angle) and lit by caustics: the sunlight the drawn waves focus, from their curvature where the sun's refracted ray crossed them (1 / |Jacobian| of the refracted rays' map), blurring with depth, fading out from 10 to 20 m, in sun shadows and with the sky's share of the light. New `caustics` setting (strength, 1 physical by default, 0 off, up to 4), and `refractedSeafloorOffset`, `causticIntensity`, `causticFocusingPerMeter`, `causticSourceOffset`, `refractedSunDirection` and `refractIntoWater` for the maths.
- b163e90: Water: close-up detail and sun glitter. The ripples finer than the smallest wave tile, the rest of Cox & Munk's slope variance from the wind, are drawn as normal detail near the camera (`WAVE_DETAIL_SCALES`; `WaveSurface.setSurfaceMeanSquareSlope`), and the roughness gives up what they draw. On the wave mesh, the sun's glint off the ripples too fine to draw glitters: cells about a pixel wide flash in turn along the glint, instead of one smooth, milky highlight.
- b4ebf17: Water: the wave mesh reflects with water's index of refraction (`WATER_INDEX_OF_REFRACTION`, 1.34) and glows where the atmosphere's sun shines through the crests towards the camera, turquoise from the water's optics: `computeWaterOptics` and `water.state` give the new `crestTransmittance` per band (sunlight scattered once through `WATER_CREST_THICKNESS_METERS` of water). The mesh's shading callback receives the view at each fragment (`WaveMeshView`: normal, direction to the camera, wave height) and may return an `emissive` colour.
- b62d174: The wave mesh draws only the blocks of its rings that can be in the camera's view, about a third fewer triangles. Breaking: `WaveMesh.mesh.material` is now a one-element array; read the material from `WaveMesh.material` instead.
- 52c976d: Water: the sea mesh reads the ground under it from a map of the terrain drawn from above (a depth cache), so it draws only over water and at the water's own level, the height of its nearest shore (found by a jump flood on the GPU): lakes below sea level, a terrain whose sea sits on the geoid or over a drawn seafloor, polders and low coasts come out right. Its waves flatten at the shore and, with `depthFromElevation`, calm where they would break in the shallows, with the seafloor showing through. Probes report the water's level and whether the point is on land (`onWater`).

  Globe: `terrain.renderTiles(renderer, camera, target, material, clearColor)` draws the terrain's tiles alone with one node material, for a plugin's own view of the ground; tile meshes sit on `TERRAIN_LAYER`.

- b3429bf: Foam left by breaking crests drifts downwind with the surface current (3 % of the wind) and spreads as it fades, carried from frame to frame on the GPU (a semi-Lagrangian gather over a ping-pong buffer). The spreading keeps its rate whatever the frame rate, the resampling's own spread counted per cascade, except where the resampling alone spreads the foam more than asked (the finer cascades in a fresh wind). The bubble cloud the crests drive under the surface shows as a turquoise-white glow under and around the foam, coloured by the water it is seen through.

  New: `WaveSurfaceNodes.bubbles` (optional: nodes built by hand still type, and none counts as 0), `bubbleCloudAlbedo`, `WATER_BUBBLE_CLOUD_ALBEDO`, `WATER_BUBBLE_CLOUD_DEPTH_METERS`, `WAVE_FOAM_WIND_DRIFT_SHARE`, `WAVE_FOAM_SPREAD_SHARE`, `WAVE_BUBBLE_LIFETIME_SECONDS`, `WAVE_BUBBLE_SPREAD_SHARE`, `foamStepSeconds`, `foamDiffusionWeight`, `foamTraceFraction`, `foamResampledDiffusionWeight`, `foamGatherWeights` and its `FoamArithmetic`, and a `lifetimeSeconds` parameter on `foamKept` (default `WAVE_FOAM_LIFETIME_SECONDS`).

- d05e870: `water.gpuTimes` gives the sea's GPU time per pass (the waves' simulation, the depth cache's shore pass, the probes) when the renderer is created with `trackTimestamp: true`, read back every 30 frames. New exports: `WaterGpuTimes`, `WATER_GPU_TIME_RESOLVE_FRAMES`, `computeGroupMilliseconds`, `tracksGpuTimestamps`.
- ce8ef3d: Water: under WebGPU the waves are simulated in compute shaders (`WaveComputeField`), at no CPU cost, and draw foam on the crests that break: the Jacobian of the choppy displacement, thresholded so the foam covers the whitecap share (Monahan) and giving way to an even pallor where the waves fade out. WebGL2 keeps the CPU simulation. `WaveField` now writes every cascade into one array texture (`field.texture`, `cascade.slopes`). Globe: `PluginFrame.renderer`, the renderer drawing the frame, for a plugin's own GPU work.
- a564b48: Water: foam lasts. On the GPU each wave tile keeps the foam its breaking crests leave, fading over `WAVE_FOAM_LIFETIME_SECONDS` (4 s), so foam trails behind the waves that broke; crests breaking at once are `WAVE_BREAKING_SHARE` of the whitecap coverage, the rest is the foam they left. Near the camera the foam breaks into bubbly cells that open into a web as it thins.
- 532bcbb: Water: the sea mesh puts its detail where the camera looks and goes finer at the water. Its rings centre ahead of the camera along the view (`lookAhead`: half the way to where the view meets the sea, at most four camera heights), so the finest lie in view rather than under and behind it, still snapping to their cells. Two more rings (`WAVE_MESH_LEVELS` 10) take the innermost cell down to 1.6 cm right at the water (`WAVE_MESH_MINIMUM_CELL_METERS`), where the short chop becomes geometry, with the same reach; about 146 000 triangles instead of 118 000.
- c406142: New package `@earthkit/water`: a physically based sea as a plugin (`new Water()`, `<Water>` from `@earthkit/water/react`). Wherever the terrain is water, it shades over the imagery and terrain styles: the colour from the water's optics (seawater, phytoplankton and dissolved matter absorption and scattering, from `chlorophyllMilligramsPerCubicMeter` and `salinityPartsPerThousand`), the gloss from the wind after Cox & Munk (so under `<Atmosphere>` the sea mirrors the sky and the glint widens with the wind), whitecaps after Monahan, the seafloor through shallow water (`depthFromElevation`), and a map colour on the flat map. Presets: `map`, `calm`, `breeze`, `open-ocean`, `storm`, `coastal`. Settings update uniforms only.

  `@earthkit/globe` exports `terrainFlatMorph`, 0 on the globe and 1 on the flat map, for terrain shadings that fade to a map colour.

- ef0648c: Water: a `quality` option for phones, read once. `'auto'` (the default) picks `'low'` on a touch screen and `'high'` otherwise (`detectWaterQuality`). Low simulates the waves at 128 texels a side instead of 256 and steps them every other frame, lays the mesh with 32 cells a ring instead of 48 (about 66 000 triangles instead of 146 000, same reach), and leaves out the close-up ripples, the sun's glitter and the foam's cells (`WATER_QUALITY_LEVELS`). `WaveSurface` takes `computeGridSize`, `detail` and `framesPerSimulationStep`; the mesh's innermost cell now follows its resolution.
- 4638f42: Surf that refracts: the surf's crests now come in from offshore and bend over the shallows to follow the coast, wrap
  round headlands and fan into bays, keeping the swell's phase from offshore, and fade behind land no ray reaches. The
  phase is the eikonal `|∇φ| = k(h)` (linear dispersion, `dispersionWavenumber`) solved on the GPU over the depth cache's
  map after each redraw (`WaveSurfRefraction`, 32 iterations a frame for 12 frames), with `solveSurfRefraction` as its CPU
  reference. New setting `surfDirectionDegrees` (default: the swell's direction when it is the taller, else the wind's),
  `WaterState.surfDirectionDegrees`, `WaveMesh.setSurf`'s direction and `WaterGpuTimes.surfRefractionMilliseconds`.

  Where a coast crosses the map's open edges, the swell meets it refracted as inside (the edges' ghosts carry the phase
  refracted along them); the refracted surf hands over to the fallback by height near the solved square's edge and
  crossfades over 1.5 s when a solve is published, and follows the plane when it is laid again.

- f0208e1: Water: under WebGPU, a displaced sea mesh near the camera (geometry clipmaps, finest at the camera's feet, morphing between rings, flattening into the terrain's sea at its edge), moved by the waves' height and choppy displacement computed on the GPU (`waveMesh`, default true). Wave probes sample the sea as the mesh draws it, on the GPU with an asynchronous readback, to float a boat (`water.createProbe()`, `useWaveProbe` in React). The waves are seeded (`waveSeed`), and `waveSurface.timeSeconds` can be set to show the same sea on several WebGPU clients.

  Globe: terrain shadings get a `mask` slot (`NodeMaterial.maskNode`), to discard the ground where a plugin draws geometry of its own.

- cb1f8d4: The seafloor shows through the shallows near every shore with no depth data (`seafloorFromShore`, default true): it slopes down from the nearest shore at the new `seafloorSlope` (default 0.03), which the surf shoals over too. Custom mesh shadings get `ground.seafloorWeight` (how much `ground.depthMeters` is known, 0 to 1): weigh the depth by it, as it no longer reads very deep where unknown.
- 606141e: Water: a storm that looks like one. From 8 m/s of wind the waves steepen (choppiness 1 to 1.3 by 20 m/s, `choppinessForWind`), the foam left behind lies in streaks along the wind, longer as it rises (`WAVE_FOAM_STREAK_STRETCH_PER_METER_PER_SECOND`), and from 15 m/s spume whitens the faces around the breaking crests. A new `cloudCover` setting (0 to 1; 0.9 in the `storm` preset, 0 in the others) dims the sun's glow through the crests, its glitter and the light under the waves. Presets gain a `cloudCover` value, and `WaterState` reports it.
- 5d7dfe4: The surf zone: where the surf breaks, whitewater trails each breaking crest and thins until the next, over a lasting
  sheen of foam, all broken into the whitecaps' patches, and the water is clouded with stirred-up sand (the seafloor's
  colour). `WaveMeshGround` gains `surfZone` for custom mesh shadings, and `WaveSurface.patternFoam` breaks any foam
  density into patches.
- 6e57ab7: Surf near the shore: on the wave mesh, a train of waves runs straight at the nearest shore, shortens and steepens over
  the shallows and breaks with foam at 0.78 of the depth. New settings `surfHeightMeters` (default 0.6 of the wind sea's
  significant wave height, 0 for none) and `surfPeriodSeconds` (default the wind sea's peak period). Without depth data
  the wind's waves now also calm towards the shore, over a gently sloping beach. The depth cache keeps the distance and
  direction to the nearest shore (`WaveDepthCache.sampleShore`). New exports: `peakPeriodSeconds`, `deepWavenumber`,
  `shallowWavenumber`, `shoalingCoefficient`, `surfPhase` and the `SURF_*` constants.
- 956cf5c: Waves spread around the wind as Donelan and Banner measured (`donelanBannerSpreading`): long crests at the peak, wider short waves. New `swell` setting: long, regular waves from a distant storm on top of the wind's sea, free per frame, feeding the surf; the `calm` and `open-ocean` presets carry one.
- d51969a: Waves: the physical presets draw an FFT ocean near the camera. A JONSWAP spectrum from the wind (`windSpeedMetersPerSecond`, new `windDirectionDegrees` and `fetchKilometers`) with gravity-capillary dispersion from the water (new `temperatureCelsius`, and salinity, through density and surface tension) shapes four tiles (800 m, 110 m, 15 m, 2.1 m) simulated on the CPU every frame while the camera is below 30 km and off the flat map and laid on a plane under the camera with 64-bit offsets. They tilt the sea's normal and fade out where too small to draw, the roughness taking their slopes back, so the glint stays right at every distance. `waves: false` turns them off; `state.significantWaveHeightMeters` reports the sea state. New exports: `WaveField`, `WaveSurface`, the spectrum functions.
- 6951885: WebGL2 follows the quality level: the CPU's wave simulation is a quarter of the level's grid (64 texels a side at high, 32 at low and minimal, `cpuGridSizeFor`) and steps every `framesPerSimulationStep` frames, and `adaptiveQuality` judges the frame time there too. Each wave's random phase is now hashed from the seed and its wavenumber, so every quality level and device draws the same long waves for the same seed (the sea for a given seed changes once with this release).

### Patch Changes

- 01d77b0: Water: `adaptiveQuality` is gentler. It only judges frames while the wave mesh is drawn, waits 10 s after a start or a change (shaders compile, tiles stream) and 5 s of slow frames before acting, and lowers high to low only, never to `'minimal'`: a busy GPU kept dropping to the level without a wave mesh, so the waves seemed gone. `'minimal'` is still picked for a software renderer under `quality: 'auto'`, or by choice (`water.setQuality('minimal')`).
- b88ad52: Less CPU per frame: the depth cache redraws for changed tiles at most once a second (`WAVE_DEPTH_CACHE_REFRESH_SECONDS`,
  was four times a second). Each redraw draws every tile again, a few milliseconds of the frame, and tiles change nearly
  every frame while the camera moves. A move of the mesh still redraws it at once.
- ce99b6d: The sea reflects the clouds. The atmosphere's light composes the sky layers (`earth.skyLayers`, such as `@earthkit/clouds`) over the sky it mirrors on glossy materials, as `sky * a + rgb`, so `@earthkit/water`'s wave mesh and terrain sea show broken cloud instead of a clear blue: one lookup per glossy pixel, skipped where the mirror ray points into the ground. `AtmosphereLight.skyLayers` is set by the `Earth`, as `sunShadows` is.
- ce82f7e: `Terrain.renderTiles` walks only the terrain's tiles, not the whole scene, so the sea's depth cache no longer pays for every label, building and marker when it refreshes; the water's adaptive quality steps down below 50 frames a second instead of 30.
- e4e36f1: Waves shaped by the local depth, per wavelength: where the depth is known (`depthFromElevation` or `bathymetry`), each cascade is weighted at its wind sea's and its swell's energy-weighted mean wavenumbers, the wind's sea by the TMA spectrum (Kitaigorodskii's depth function) and the swell by linear shoaling, so the long waves feel the bottom over the shallows while the short chop runs on; the depth-limited breaking (McCowan) then caps the height the depth left, never damping twice. Deep water and unknown depth are unchanged. New: `kitaigorodskiiDepthFunction`, `windSeaDepthFactor`, `swellDepthFactor`, `cascadeDepthWeight`, `depthShapedHeightRatio`, `breakingFactor`, `WAVE_UNKNOWN_DEPTH_METERS`, `WaveCascade.windMeanWavenumber`, `swellMeanWavenumber`, `swellShare` and `heightVariance`, `depthFrequency`, `WAVE_BREAKING_DEPTH_RATIO` from the package index, `WaveSurface.depthWeights` and `depthShapedHeightRatio`, and optional depth arguments (`depthWeights`, `depthMeters`) on `WaveSurface.sampleDisplacement`, `sampleSlope` and `sampleWaves`.
- d6821f9: The wave mesh's pixels read two textures per wave cascade instead of three: the foam texture also carries the shear the whitecaps need (8 reads instead of 12 at every quality level).
- be1d4d9: The sea mesh no longer floats in a plateau metres above the sea near coasts, with stretched walls where two shores met.
  Its level now comes from the terrain's own water level (`terrainWaterLevelMeters`: sea level on a raster DEM, the drawn
  height under a quantized mesh's mask), taken only from flat water and spread from the nearest flat water to the coast.
  On a flattened Terrarium sea the old rule kept only the coast's climbing triangles, 4 to 11 m up at Étretat. The level is
  stored over sea level rather than over the wave plane, so its half floats keep millimetres instead of up to 12 cm. Land
  within half a cache texel of the coast is no longer cut away under the mesh.
- 51d6e93: Water: the foam's bubbly cells and wind streaks come from a small tiling texture built once (`createFoamTexture`, 256² texels, shared), read in one lookup, instead of cellular and fractal noise worked out for every pixel. That noise cost about 70 % of the sea's frame: on a CPU renderer a frame of the storm drops from about 3 s to 0.9 s, and GPUs gain in proportion. The look is the same.
- be1177b: No more plateaus and lines in the sea near coasts: the water's level near a shore is now the lowest water drawn at or
  above sea level within about a kilometre (it was 64 m), so a coarse terrain tile whose coastal triangles climb under
  its water mask no longer lifts the sea into a step with a stretched wall; and the one-texel cracks between terrain
  tiles of different detail are filled before the shore pass, so they no longer cut green lines out of the sea.
- f3a705d: `water.setQuality` now changes everything at run time: the wave mesh's resolution (its rings are laid again) and the
  close-up detail (ripples, foam cells, glitter), which the shaders now branch on instead of leaving out when built. A
  level picked with `setQuality` stays: it turns `adaptiveQuality` off, which could otherwise take it back down.
- 5a46b46: The wave mesh's depth cache scrolls with the mesh like a clipmap: when the camera travels, only the strips the move uncovers are drawn from above (about 2 % of the map for a move along one axis) instead of the whole map at every snap. `WaveDepthCache`'s textures (`ground`, `shore`, the new `seafloor`) now wrap around the plane, read through `sample`, `sampleShore` and `sampleSeafloor`; `bathymetryTarget` gives way to `seafloor`.
- 4964cce: Fix the sea mesh on real coastlines: each shore takes its level from the lowest water drawn at or above sea level
  within four texels, so water no longer floats in patches over beaches whose triangles climb under the water mask; the
  surf's dispersion no longer overflows to NaN (spikes) on GPUs whose `tanh` does for large arguments; the surf zone's
  sand and distant foam are fainter.
- 290aafe: Water: the terrain's fragments skip the waves wherever none can show: on land, on the flat map, under the wave mesh (which draws the sea there itself), with the waves off, and farther than the largest cascade reaches (beyond about 6 m a pixel). They used to sample every cascade, the close-up ripples and the foam for every terrain pixel and weigh it away. On a CPU renderer the sea with its waves off costs a third less, the full storm about 15 % less; a view over land gains the most. `WaveSurface.sampleWaves` takes an optional `where` condition, and `fragmentPlane()` gives a terrain fragment's place on the wave plane.
- 4c13ae1: The wave mesh's glow through the crests, its glitter and the light under the waves now dim in the sun shadows of `earth.sunShadows` (clouds), per pixel, as the sun's own light on the sea already did.
- 8f8c5f0: Steadier sea near the camera: the wind's waves no longer calm by the distance to the shore without depth data (the
  shore map is redrawn as the camera moves, and the open sea changed with it); the surf's crests take their phase per
  pixel from the shore map instead of across the mesh's triangles (no more sawtooth, stretched crests), and fade out
  where the shore map is too coarse to place them.
- bbe6897: The GPU simulates 256 texels a side per cascade (`WAVE_COMPUTE_GRID_SIZE`), so the waves near the camera come from longer tiles and the tiling no longer shows; the CPU path keeps 64. The seafloor (`depthFromElevation`) no longer shows where the elevation model holds no depth (sea filled at 0 m), which drew sand rectangles off coasts.
- 4dc729f: Water: the wave mesh draws both sides, so a crest rising over a low camera shows the waves' underside (the sunlight through the water above, turquoise, `WaveMeshShading.underside`) instead of a black hole.
- efe63ae: Under WebGPU the wave textures are mipmapped with their slopes' mean square (LEAN mapping, Olano & Baker 2010; Bruneton,
  Neyret & Holzschuch 2010): each tile is read at the level of the pixel's footprint, filtered instead of faded out, and
  the slope variance it hides inside the pixel becomes roughness texel by texel instead of the tile's average. The longest
  tile now carries on, filtered, to where a pixel spans 100 to 400 m (`WAVE_FILTERED_FADE_LEVELS`), so the swell breaks up
  the sun's glint far off. One small compute dispatch per mip level; no extra texture read per pixel near the camera, two
  beyond. The CPU path (WebGL2) is unchanged.
- 039bab4: Water: the GPU's wave simulation runs in 2 dispatches instead of 18. The row transform advances the spectrum and the column transform writes the textures and the foam, each workgroup transforming a whole row or column in workgroup memory with two radix-2 stages per barrier, instead of one dispatch per stage through the storage buffers. The buffers are read and written far less often, the CPU encodes a frame in a fraction of the time, and a 512 grid now fits WebGPU's workgroup limit. The waves are the same. `createButterflies` gives way to `createFourierStages`, `fourierStageIndices`, `FOURIER_STAGE_STEPS` and `bitReversed`.
