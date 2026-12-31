# @earthkit/boats

## 0.1.0-beta.10

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.9

No changes: released with the other `@earthkit` packages.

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

### Patch Changes

- The package includes its `CHANGELOG.md`. ([#428](https://github.com/Romainlg29/earthkit/pull/428))

## 0.1.0-beta.0

### Minor Changes

- 409e667: Bow spray and bow foam follow the hull's real waterline: the boat measures it from the model in `boat.hull` at its draft
  (`boat.waterline`, `boat.measureWaterline()`), so the sheet comes off the stem and along the bow's sides on a ship of any
  size and shape instead of two lines at the full beam. Without a model, a pointed bow over the front quarter. New exports:
  `measureWaterline`, `waterlineFromShape`, `waterlineHalfWidthAt`, `createWaterline`, `HullWaterline`.
- bf8e76d: Exports by subpath: `@earthkit/globe` keeps the everyday API and the rest moves to `/nodes`, `/rendering`, `/plugin`, `/atmosphere`, `/tiles`, `/vector` and `/geodesy`; `@earthkit/water/physics` and `/nodes`, `@earthkit/draw/geometry`, `@earthkit/boats/hull` and `@earthkit/scatter/placement` hold the rest of the plugin packages' names, and the root no longer re-exports them
- 2e4e148: Callbacks are read through React 19.2's `useEffectEvent`, so the `react` peer range starts at 19.2 and an inline arrow function reloads nothing: `createWorker`, `transformRequest` and `onStyleImageMissing` on the sources, `<Terrain material>`, and the event handlers of the hooks and components. `createMaterial` is renamed `material` (`Terrain` option and prop, `TerrainStyle.material`); a new `material` function applies to tiles loaded afterwards, so remount `<Terrain key>` to restyle.
- e054485: Breaking: `<Water>` is a provider. It makes the `Water` plugin and `useWater(selector)` reads its state (resolved settings, which parts are on, `quality`, `setQuality`, `instance`) from anywhere under it; `<Boat>` and `useWaveProbe`, `useWaveBuoyancy` and `useWavePressure` read the sea from it, so the `water` prop, the `water` argument and `<Water ref>` are gone. The sea's parts are children, each on while mounted: `WaterWaves`, `WaterWaveMesh` and `WaterSeafloor` replace the `waves`, `waveMesh`, `depthFromElevation` and `seafloorFromShore` props, and `BoatWake` and `BoatSpray` replace `<Boat wake spray>`. `@earthkit/globe` gets `QuantizedMeshWaterMask` in place of `<QuantizedMeshSource waterMask>`; a React `QuantizedMeshSource` no longer reads the water mask unless that child is mounted (vanilla keeps `waterMask: true`), and `useStableValue` and `useStableCallback`, so option objects and worker factories compare by value instead of through `JSON.stringify`. In core, `Water` is a `StatefulPlugin` (`getState`, `subscribe`) with `setFeature`, and `QuantizedMeshSource` has `setWaterMask`.

  Migration: `<Water ref={setWater} preset="calm" depthFromElevation />` and `<Boat water={water} wake spray />` become `<Water preset="calm"><WaterWaves /><WaterWaveMesh /><WaterSeafloor source="elevation" /><Boat><BoatWake /><BoatSpray /></Boat></Water>`; `<QuantizedMeshSource waterMask>` becomes `<QuantizedMeshSource><QuantizedMeshWaterMask /></QuantizedMeshSource>`; `useWaveBuoyancy(water, hull)` becomes `useWaveBuoyancy(hull)` under `<Water>`; `<Boat longitudeDegrees latitudeDegrees>` becomes `<Boat position={[longitudeDegrees, latitudeDegrees]}>` (and `new Boat({ position })`, `boat.setPosition({ position })`).

### Patch Changes

- 2ac006d: `<AnchorHtml position>` places your own HTML at a place, `<Anchor position>` holds three.js children, and `useAnchorDrag` drags either; the library draws no markup and injects no CSS. Positions are `[longitudeDegrees, latitudeDegrees, heightMeters]` tuples, also in core: the core `GeographicAnchor` is now `Anchor` (`earth.createAnchor(position)`, `anchor.setPosition(position)`) and `AnchorHtml` is its DOM twin. `Marker`, `Popup`, `useMarker`, `defaultOverlayStyles` and the `earthkit-*` CSS classes and variables are gone: render a popup as an `<AnchorHtml>` while something is selected. `Geocoder` no longer takes `marker` or `markerContainer`: draw the selection from its state.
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
- 284821b: Every React component now makes its vanilla instance once per mount with the new `useInstance(create, dependencies)` hook (exported from `@earthkit/globe/react`, for your own components and plugins too), which disposes it on unmount and keeps one live instance through StrictMode's double mount, so `<Earth>`, `<Atmosphere>`, `<Water>`, `<Marker>`, `<Popup>` and the headless controls no longer leak or dispose early. `<Terrain>` and `<Imagery>` build in the commit that mounts their sources, without an extra render, and changing `<Earth initialView>` after mount now warns in development and says to remount with a `key`.
- 6d52597: Every export has JSDoc with an `@example` that is typechecked against the source.
- f692118: The packages now build for ES2024, and the code follows a strict type-aware lint with no change in behaviour.
- ea72287: Breaking: plugins install through providers. `<EarthProvider plugins>` and `usePlugin` are removed; `createPluginStore` (with `StatefulPlugin`) makes a plugin's provider and selector hook, and `useInstallPlugin` is what a plugin package's own components use. `@earthkit/draw` gets `DrawProvider` and `useDraw(selector)` (state, actions and `instance` in one store, like `useEarth`) and `@earthkit/measure` gets `MeasureProvider` and `useMeasure(selector)`; `useDrawState`, `useMeasureState` are removed, and `useDrawEvent` and `useElevationProfile` read the provider instead of taking an instance.

  Migration: replace `<EarthProvider plugins={[draw]}>` and `useDrawState(draw)` with `<DrawProvider>` inside `<EarthProvider>` and `useDraw(state => state)` (`const [mode, setMode] = useDraw(s => [s.mode, s.setMode])`); `useDraw()` is the `Draw`. Likewise for `Measure`. For any other plugin, `createPluginStore({ name, create })`.

## 0.1.0-alpha.7

### Patch Changes

- 157fbe9: Boats and wave probes no longer allocate or re-upload unchanged data every frame: a still hull skips resampling its corners, probes update in place, the wake's pressure buffer sends only the pressures in use, and an idle boat's spray uploads nothing.
- 1447c4f: The spray's shader compiles in the background from the frame a boat is added, so a boat throwing its first spray no longer stalls the frame on the GPU's compile.
- 4ccc353: New in `@earthkit/globe`: allocation-free geodesy helpers on plain numbers, `greatCircleDistanceMeters`, `EARTH_MEAN_RADIUS_METERS`, `geodeticToEarthCentered`, `earthCenteredToGeodetic` (with `GeodeticRadians`), `meridianRadiusOfCurvatureMeters` and `primeVerticalRadiusOfCurvatureMeters`. Draw, geocoder, water and boats now use them instead of their own copies, with the same results (positions differ only in the last floating-point digits, well under a micrometre).

## 0.1.0-alpha.6

### Minor Changes

- ce831e5: Softer spray: each clump is now a sphere impostor (a camera-facing square shaded as a sphere, soft at the edge and
  broken into drops) that glows with the sunlight its drops scatter forward against the sun, instead of a small
  polyhedron. `boat.spray.mesh` is now a `Mesh` drawn `count` times rather than an `InstancedMesh`.

## 0.1.0-alpha.5

## 0.1.0-alpha.4

### Minor Changes

- e4ce330: New package `@earthkit/boats`: boats on an `@earthkit/water` sea. A `Boat` plugin (and `<Boat>` in `@earthkit/boats/react`) floats a hull on the waves, moves it on its own at a speed and rate of turn (or where `setPosition` puts it), and presses the water with the weight it displaces, so its wake comes from the sea's interactive waves: Kelvin arms at low speed, narrower once it planes. It whitens the water astern and, past a Froude number of 0.25, along the bows. The app's model goes in `boat.hull`.
- d4c66e5: Boats throw spray: a sheet off each bow once the bow wave breaks and a burst when the bow slams into a wave, drifting with the sea's wind and falling back into it (`spray`, default true; `boat.spray` is a `BoatSpray`). Simulated on the CPU, drawn in one instanced draw lit by the sun, on WebGPU and WebGL2.
