# @earthkit/clouds

## 0.1.0-beta.10

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.9

### Minor Changes

- Clouds on `quality: 'auto'` keep up with slow GPUs, and get finer again when there is room. They keep measuring frames while they show instead of deciding once, step the resolution down in smaller steps to a sixth of the screen's width and height (`CLOUD_ULTRA_RESOLUTION_SCALES`, `CLOUD_LOW_RESOLUTION_SCALES`), and try a step back up while frames are under `CLOUD_FAST_FRAME_SECONDS`, judged on `CLOUD_TRY_SAMPLES` frames; a resolution left as slow is tried again after `CLOUD_RETRY_WINDOWS` windows, twice as long after each failed try, and the volume comes back the same way once given up. Under 0.3 of the screen the clouds are rebuilt from 16 frames of offsets, so the lowest resolutions stay sharp. Giving the volume up shrinks its reach by the same share each second over four seconds instead of taking it off between two frames. ([#509](https://github.com/Romainlg29/earthkit/pull/509))
- `quality: 'auto'` judges a window of frames by their mean past the slowest twentieth (`typicalFrameTime`, also behind `framesTooSlow`), not by their median: clouds that drop a fifth of their frames or more now step down, where the median had looked quick. A finer step that proved slow waits twice `CLOUD_RETRY_WINDOWS` before its next try, and twice as long after each more. A lone slow window under 40 frames per second no longer steps down: it takes two in a row, so other work on the device does not soften the clouds. Once lowering the resolution has gained nothing, frames as slow (the slowest window of those steps) no longer step down, so a device whose frames drop for other reasons keeps its finest resolution. ([#511](https://github.com/Romainlg29/earthkit/pull/511))
- Under a low sun, cumulus and stratocumulus cast the long shadows their towers do, so the ground near sunset is darker below a field of them. They used to let too much light through. Drawing the shadow map costs more while the sun is lower than about 40°. ([#498](https://github.com/Romainlg29/earthkit/pull/498))
- When `quality: 'auto'` gives the volume up on a slow GPU, the clouds near the camera no longer turn into the flat layer. A cheaper stand-in, built only for `'auto'`, reads the volume's own cells along each ray without a march (at most 13 cell reads a pixel, plus the coverage map and the cover's noise where the ray starts and every 20 km along a level ray) and draws the clouds where the volume has them, with their sides shaded from the sun. On an Intel Iris Xe at `'low'` it takes 1.5 to 2.7 ms, against 2.7 to 4.5 ms for the volume at half that resolution, with half the volume's flicker. From a plane the cover is lower than the volume's (25 % against 44 % at 2.9 km): level rays are clear between the last read, about 10 to 25 km out, and the far layer, which still draws from 140 km. Seen from a plane at cloud height, tall clouds can still look like stacked plates and large tops flatter than the volume's, so the switch still shows there. Shadows and reflections no longer change when the volume is given up. ([#515](https://github.com/Romainlg29/earthkit/pull/515))
- Distant heaped clouds are single, volumetric clouds up to 200 km from the camera (`CLOUD_VOLUME_RANGE_METERS`, 50 km before). They used to merge into flat sheets past 50 km. Nearby clouds look the same. ([#497](https://github.com/Romainlg29/earthkit/pull/497))

## 0.1.0-beta.8

### Minor Changes

- `<CloudBand>` (`clouds.createBand()`) gives a strip of the globe a cloud cover of its own, along a line: the overcast ahead of a front, or the clearing behind one. ([#481](https://github.com/Romainlg29/earthkit/pull/481))
- `<StormClouds>` (`new StormClouds()`) draws thunderstorms where you place them: `createStorm()` gives one with a tower, an anvil that drifts with the wind aloft and rain, to move and shape through its fields. `thicknessMeters` goes up to 20 000. ([#479](https://github.com/Romainlg29/earthkit/pull/479))
- `clouds.createProbe()` reads the clouds at a point that moves, on the CPU: how thick the cloud is there, how much sun gets through to it and the light around it, so that vapor, smoke or a cabin match the cloud they fly through. ([#475](https://github.com/Romainlg29/earthkit/pull/475))
- Clouds drift in any direction. `windDirectionDegrees` on `<Clouds>` is where the wind blows from (270, from the west, by default), and a weather's clouds follow its whole wind rather than its eastward part. They now move at the wind's speed around the camera, where they were slower away from the equator, and cirrus' fibres lie along the wind. ([#478](https://github.com/Romainlg29/earthkit/pull/478))
- Lightning has a place. The volumetric clouds glow around each flash instead of the whole sky flaring at once, and `<Lightning onFlash onThunder>` (or `addEventListener` on the effect) tell where it is and when its thunder reaches the camera, how loud and how long, for sound. `clouds.createFlash()` puts a light of your own inside the clouds. ([#477](https://github.com/Romainlg29/earthkit/pull/477))
- Each cumulus casts its own shadow on the ground and the sea, under the cloud as drawn. A field of them used to cast one wide shadow that matched none of its clouds. ([#487](https://github.com/Romainlg29/earthkit/pull/487))
- Heaped clouds are single, solid clouds: cumulus of many sizes stand apart with clear sky between them, the larger the taller, with cauliflower heads and nearly flat bases, white on the side of the sun and grey-blue on the other. They were clusters of small lumps before, evenly lit. Stratus sheets thin out a little further at their edges. The same settings and `seed` now draw other clouds. ([#486](https://github.com/Romainlg29/earthkit/pull/486))
- Storms look like cumulonimbus: a tower about as wide as it is tall with a flanking line of smaller ones, crisp billows, an anvil it flares into, and light that comes in by its sides. A `CloudStorm` is 4500 m in radius by default (3000 before), a `Storm` a third of its height (a quarter before), and a `<StormClouds>` layer has 13 000 m of room (12 000 before). ([#484](https://github.com/Romainlg29/earthkit/pull/484))

### Patch Changes

- A storm's anvil no longer breaks into white dots along its thin edges, and several storms together cost less: each step works out only the towers and anvils near it. ([#485](https://github.com/Romainlg29/earthkit/pull/485))

## 0.1.0-beta.7

### Patch Changes

- Rain and snow shafts stop at about sea level where the ground has not loaded yet. They used to carry on underground and turn everything below the horizon pale until the terrain arrived. ([#466](https://github.com/Romainlg29/earthkit/pull/466))

## 0.1.0-beta.6

### Patch Changes

- Thin clouds and cloud edges near the camera no longer show fine parallel lines a few pixels apart, clearest at a low exposure, nor do rain shafts along their lower edges. Each pixel's steps now start at a random share of a step instead of a regular pattern's. ([#452](https://github.com/Romainlg29/earthkit/pull/452))

## 0.1.0-beta.5

### Patch Changes

- From inside a volumetric cloud in thick haze, such as the `storm` weather's, a faint line no longer shows along the horizon: the cloud's light above and below it was taken at different heights. ([#451](https://github.com/Romainlg29/earthkit/pull/451))
- Rain and storm skies change much less when `quality: 'auto'` gives up the volume on a slow computer: clouds that do not show are now as dark as their own thickness makes them, and hide the brighter deck above them. Climbing through one of two stacked cloud layers no longer changes the haze and the sky in a single frame at its top. New on `AtmosphereContext`: `undrawnDeckBrightness`, which `@earthkit/clouds` sets. ([#449](https://github.com/Romainlg29/earthkit/pull/449))

## 0.1.0-beta.4

### Minor Changes

- `clouds.createTransmittanceAlongRay(camera)` tells an effect's shader how much of its light the clouds in front of it let through, so that glows, vapor and particles drawn after the clouds fade inside them. ([#446](https://github.com/Romainlg29/earthkit/pull/446))

### Patch Changes

- With `quality: 'auto'`, the volumetric clouds no longer vanish for a few seconds on desktops that draw them at 25 frames per second or more: only slower ones still try a round without them. ([#443](https://github.com/Romainlg29/earthkit/pull/443))
- The clouds no longer show a faint grid of dots and hatching up close: the frames blended together now sample the cloud at evenly spread depths. ([#439](https://github.com/Romainlg29/earthkit/pull/439))
- Turning the camera no longer leaves pale dots of cloud on an object in front of the clouds, near its edges. ([#448](https://github.com/Romainlg29/earthkit/pull/448))
- Inside a cloud or its mist, thin straight lines and a band no longer show along the horizon. ([#445](https://github.com/Romainlg29/earthkit/pull/445))
- Clouds keep their edges while the camera flies: from among or inside them, far edges no longer turn to steps until it stands still. ([#444](https://github.com/Romainlg29/earthkit/pull/444))
- Cumulus are no longer dark when the camera is inside one, as in the `storm` and `fair` weather: the light that diffuses through them now shows around the camera. From more than a few hundred metres away they look the same. ([#442](https://github.com/Romainlg29/earthkit/pull/442))
- See-through objects on `TRANSLUCENT_LAYER` no longer vanish against clouds: `@earthkit/clouds` draws its clouds behind them or over them by their distance. Within a layer's heights, an object fades into its clouds over about 300 m. `getTranslucentOnScreen` (`@earthkit/globe/nodes`) gives a render pass of your own what that layer drew at the pixel. ([#441](https://github.com/Romainlg29/earthkit/pull/441))

## 0.1.0-beta.3

### Patch Changes

- The inside of a cloud deck (`stratus` and `stratocumulus`: the rain, snow and overcast presets) is no longer black: light now diffuses down through it, so it reads as an even pale grey, and its base is lighter from below. Clouds behind an object, an aircraft or a ridge, now reach its silhouette: the stepped sky-blue outline around it is gone, for the rain shafts too. ([#437](https://github.com/Romainlg29/earthkit/pull/437))

## 0.1.0-beta.2

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.1

### Minor Changes

- `Clouds` draws rain shafts: with `showerVisibilityMeters` finite, grey rain or snow hangs from the thickest cells to the ground, streaked and lit by what the cloud above lets through, seen from below the layer. `cloudSettingsForWeather` sets it on the low layer from the weather's precipitation. ([#406](https://github.com/Romainlg29/earthkit/pull/406))
- Clouds up close have torn, wispy edges and relief on their undersides at the `'ultra'` quality. A sea under cumulus now
  mirrors the separate clouds and the sky between them, instead of one closed grey deck. `AtmosphereContext.getSkyRadiance`
  takes a fourth argument, `layersDrawn`: 1 when your material draws the sky layers over its result, so their gaps stay clear. ([#413](https://github.com/Romainlg29/earthkit/pull/413))
- Volumetric clouds stay on more screens: with `quality: 'auto'`, slow frames first lower the resolution they are drawn at, in the steps of `CLOUD_ULTRA_RESOLUTION_SCALES`, before giving the volume up for `'high'` (past `CLOUD_GIVE_UP_FRAME_SECONDS`). When lower ones shorten nothing (a display capped at 30 frames per second), they go back to the first. `clouds.resolutionScale` reads the one in use. ([#422](https://github.com/Romainlg29/earthkit/pull/422))
- Clouds have a volume at every quality. `'high'` drew domes and `'low'` (phones) a flat sheet; both now draw the same 3D clouds as `'ultra'` near the camera, in fewer steps and fewer pixels, and the camera flies through them. `'auto'` lowers phones too (`CLOUD_LOW_RESOLUTION_SCALES`), and when frames stay slow drops the volume and keeps the quality: `clouds.inspect().volume` reads `'off'`, where `clouds.quality` used to become `'high'`. `highestQuality` caps what `'auto'` picks, for a second layer. A quality named by the app never drops its volume: use `'auto'` on phones, or `thicknessMeters` under 100 for the flat sheet `'low'` drew. Every quality generates the 3D noise in the worker, for the first layer that has a volume. Clouds level with the camera no longer show fur or comb lines along their edges, at any quality. ([#433](https://github.com/Romainlg29/earthkit/pull/433))

### Patch Changes

- At the `'ultra'` quality, heaped clouds' surfaces show finer cauliflower billows, cumulus rise from their cores as towers with rounded heads, and stratocumulus stay broad with flat tops. ([#401](https://github.com/Romainlg29/earthkit/pull/401))
- The camera no longer stutters as it climbs or descends between stacked cloud layers: their order follows it by a uniform instead of building the passes again. Cirrus is drawn as fibres of falling ice with real thickness, which the camera can fly through, instead of thin lines on a flat sheet. ([#430](https://github.com/Romainlg29/earthkit/pull/430))
- The sky between drawn clouds stays clear instead of turning the overcast's grey. New `atmosphere.drawnCloudShare` (0 to 1, default 0): how much of the clouds `sunOcclusion` describes is drawn over the sky; the background turns grey for the rest only. `@earthkit/clouds` sets it while installed, so the sky still turns grey where its clouds are fading out near the camera or still compiling. The skylight on the ground and the haze follow `sunOcclusion` as before. ([#408](https://github.com/Romainlg29/earthkit/pull/408))
- Volumetric cumulus have nearly flat bases and lumpier heads: their billows are half as large and carve deeper towards the top over smoother undersides, fading with distance so they never shimmer, and the clouds read less as round cotton balls. ([#407](https://github.com/Romainlg29/earthkit/pull/407))
- The volumetric clouds are as dense as real cumulus: grey-blue bases and shaded flanks under white sunlit tops, instead of a flat, pale grey. ([#404](https://github.com/Romainlg29/earthkit/pull/404))
- The far cloud layer (past the volume at `'ultra'`, and everywhere at `'high'`) draws its clouds as domes that rise from their edges, and lights each top it finds through the layer's thickness on its own slope. At a low sun the lumps' flanks turned from it shade, where before every top was lit as flat. Each such top reads the clouds' noise twice more, from above. ([#399](https://github.com/Romainlg29/earthkit/pull/399))
- From orbit, clouds are no longer cut away in blocks, mostly towards the limb: part of the layer counted as behind the ground, whose depth is read up to a pixel beside the ray. Some of these holes changed from frame to frame. ([#422](https://github.com/Romainlg29/earthkit/pull/422))
- At the `'ultra'` quality, heaped clouds near the camera are single clouds with clear sky between them, of many sizes, each with its own rounded, uneven base, instead of a continuous layer with a flat underside. A cumulus field's core now covers about 60 % of the sky with volumetric clouds. Each step through a heaped cloud, and each step of its light towards the sun, reads the shape noise twice more. ([#400](https://github.com/Romainlg29/earthkit/pull/400))
- Ultra clouds cost less GPU time for the same look: the march reads the noise that places the clouds sparsely along each ray and mixes between, and the billows' texture only inside a cloud. ([#419](https://github.com/Romainlg29/earthkit/pull/419))
- `cloudType: 'varied'` (the default) leans towards heaped clouds: most regions form cumulus or stratocumulus, and flat stratus decks are the rarest, where before a third of the globe was a featureless sheet. ([#398](https://github.com/Romainlg29/earthkit/pull/398))
- No more sharp curved lines in volumetric clouds seen from above: about 12 km away, where the clouds turned brighter (the light march took fewer steps past it), and near the end of the volume's range, where thick clouds stopped at once instead of fading into the far layer. ([#422](https://github.com/Romainlg29/earthkit/pull/422))
- The volumetric clouds shade themselves more: the light march towards the sun takes six steps that each grow 1.9 times longer and reach 2.5 km (before: five steps over 1.2 km). The phase function gains a narrow forward lobe for the silver lining (lightweightvk_ai's three lobes). The light scattered deep into a cloud fades faster, and less skylight reaches the bases and the inside, so cumulus heads keep dark creases and bases at the `'ultra'` quality. ([#397](https://github.com/Romainlg29/earthkit/pull/397))
- The package includes its `CHANGELOG.md`. ([#428](https://github.com/Romainlg29/earthkit/pull/428))
- The atmosphere's sun shadow map and sky layer map are drawn only when what they hold changed, instead of every frame: `SunShadowDefinition` and `SkyLayerDefinition` take a `revision` (a number that changes when the shadow or the layer would look different; without it, every frame as before). Clouds give theirs: with a 10 m/s wind both maps are drawn about 5 times a second instead of 60. ([#409](https://github.com/Romainlg29/earthkit/pull/409))
- Full-screen passes (FXAA, clouds, `Bloom`, `LensDroplets`) no longer allocate, clear and store a depth buffer nothing reads. ([#409](https://github.com/Romainlg29/earthkit/pull/409))

## 0.1.0-beta.0

### Minor Changes

- 6cac5d5: `<CloudShadows />` replaces the `shadows` prop of `<Clouds>`, and `<ScatterGroundTint>`, `<ScatterContactShadow>` and `<ScatterWindSway>` replace the ground tint, contact shadow and wind sway props of `<Scatter>`: each feature is on while its child is mounted.
- a27eed6: `CloudCoverageMap` converts the stitched map to coverage much faster, with no main-thread stall worth the name: one read of the canvas (kept on the CPU), a table of the coverage curve and one write per pixel in place, then an upload of the data. It was the largest part of loading a map, about 75 times slower before. For subclasses: the protected `toCoverage(pixels, width, clearBeyondMercator)` and `keepCoverageSamples(pixels, width, height)` now take the pixels instead of the canvas.
- 2e4e148: Callbacks are read through React 19.2's `useEffectEvent`, so the `react` peer range starts at 19.2 and an inline arrow function reloads nothing: `createWorker`, `transformRequest` and `onStyleImageMissing` on the sources, `<Terrain material>`, and the event handlers of the hooks and components. `createMaterial` is renamed `material` (`Terrain` option and prop, `TerrainStyle.material`); a new `material` function applies to tiles loaded afterwards, so remount `<Terrain key>` to restyle.
- 4d4b2a8: `<WeatherProvider>` drives the clouds (`<WeatherClouds>`), the sea (`<WeatherWater>`), the atmosphere's haze, fog and sun occlusion, and the rain, lightning and lens effects; `useWeather(selector)` reads it. The `useWeather` props bag, `WeatherHaze` and `UseWeatherOptions` are removed. `@earthkit/clouds` exports `useCloudsInstance`.

### Patch Changes

- a99e5ee: The atmosphere splits into composable parts. Every optional feature is a child of `<Atmosphere>` that is on while mounted: `<AtmosphereStars>`, `<AtmosphereHeightFog>`, `<AtmosphereLightShafts>`, `<AtmosphereAerialPerspectiveVolume>` and `<AtmosphereStandInSky>`. `useAtmosphere(selector)` now reads the atmosphere's state from anywhere under `<EarthProvider>`, a panel outside the canvas included: the flags (`stars`, `heightFog`, `lightShafts`, `aerialPerspectiveVolume`, `standInSky`), `ready`, `lightShaftsReady` and `aerialPerspectiveVolumeReady` (false while the new shader compiles in the background), `instance` and `setHaze` (a live haze, remembered for each atmosphere that mounts later). Gone: the flat props `stars`, `heightFog`, `lightShafts`, `aerialPerspectiveVolume` and `standInSky` of `<Atmosphere>`, and the old `useAtmosphere()` (now `useAtmosphereInstance()`, inside `<Atmosphere>`). `parameters`, `cache`, `precomputedTextures` and the star map are now `initialParameters`, `initialCache`, `initialPrecomputedTextures` and `initialStarMap`, read at mount and warning in development when they change; a new haze goes through `setHaze`. Stars and the stand-in sky are off until their parts are mounted. Vanilla: `Atmosphere.store`, `Atmosphere.lightShafts` and `aerialPerspectiveVolume` are accessors that make a render pipeline rebuild, `Earth.atmosphereStore`. `@earthkit/weather/react` adds `<WeatherHaze>`, which applies a weather's haze live.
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

- 172f28a: The ultra quality's volumetric clouds no longer show rings around the camera when seen from above at a slant: the march's strides through clear air could jump past a thin cloud at the end of the ray, for some step counts and not others. A stride now stops at the ray's last step.
- 1fcb046: `<EarthProvider>` sits outside `<Canvas>`, owns the vanilla `Earth` and takes its settings (`initialView`, `view`, `viewTransitionSeconds`, `date`, `cameraLimits`, `plugins`), so a panel next to the canvas reads the same map as the components inside it (`useEarth`, `useEarthView`, `useEarthEvent`). `<Earth>` now only connects that instance to the canvas's renderer and frame loop (`renderPipeline` stays on it) and throws `<Earth> must sit inside <EarthProvider>` without one: wrap every `<Canvas>` in `<EarthProvider>` and move the props above onto it. Each provider is its own map, so several fit on one page.
- 3b72275: First beta: every `@earthkit` package moves from the `alpha` to the `beta` dist-tag (`npm i @earthkit/globe@beta`). The
  APIs may still change before 1.0.
- 284821b: Every React component now makes its vanilla instance once per mount with the new `useInstance(create, dependencies)` hook (exported from `@earthkit/globe/react`, for your own components and plugins too), which disposes it on unmount and keeps one live instance through StrictMode's double mount, so `<Earth>`, `<Atmosphere>`, `<Water>`, `<Marker>`, `<Popup>` and the headless controls no longer leak or dispose early. `<Terrain>` and `<Imagery>` build in the commit that mounts their sources, without an extra render, and changing `<Earth initialView>` after mount now warns in development and says to remount with a `key`.
- 6d52597: Every export has JSDoc with an `@example` that is typechecked against the source.
- f692118: The packages now build for ES2024, and the code follows a strict type-aware lint with no change in behaviour.
- 1fd439c: Fewer freezes on settings changes. The clouds' `shadows` setting is now a uniform once the shadow was on: turning it off and on again compiles nothing, where it rebuilt every lit shader and the frame's composite before. And a render pass that a plugin registers again under the same name (the clouds' quality, a volumetric toggle) now compiles in the background, the previous frame staying on screen, instead of all at once, and the clouds stay drawn while their new shader compiles. Only a pass that goes away, or a new atmosphere, still shows at once.
- ea72287: Breaking: plugins install through providers. `<EarthProvider plugins>` and `usePlugin` are removed; `createPluginStore` (with `StatefulPlugin`) makes a plugin's provider and selector hook, and `useInstallPlugin` is what a plugin package's own components use. `@earthkit/draw` gets `DrawProvider` and `useDraw(selector)` (state, actions and `instance` in one store, like `useEarth`) and `@earthkit/measure` gets `MeasureProvider` and `useMeasure(selector)`; `useDrawState`, `useMeasureState` are removed, and `useDrawEvent` and `useElevationProfile` read the provider instead of taking an instance.

  Migration: replace `<EarthProvider plugins={[draw]}>` and `useDrawState(draw)` with `<DrawProvider>` inside `<EarthProvider>` and `useDraw(state => state)` (`const [mode, setMode] = useDraw(s => [s.mode, s.setMode])`); `useDraw()` is the `Draw`. Likewise for `Measure`. For any other plugin, `createPluginStore({ name, create })`.

- e8021f7: Sky layers (`registerSkyLayer`, the clouds' reflections in the sea) are drawn into a cached texture of every direction
  from the ground under the camera, `atmosphere.context.skyLayerMap`, which the sky's reflections read. Installing or
  removing the clouds no longer recompiles every lit shader: only the map's pass compiles, in the background. A glossy
  pixel reads one texel instead of a cloud lookup; new `altitudeMeters` on a sky layer lets reflections meet it where it
  stands (the clouds give their layer's height). The sun shadow map's far cascade now reaches the camera's horizon, the
  whole globe from orbit, as before the map. Both passes are drawn with the scene's camera. Removed:
  `AtmosphereLight.skyLayers`.
- 3eadae3: Sun shadows (`registerSunShadow`, such as the clouds') are drawn into a cached shadow texture around the camera,
  `atmosphere.context.sunShadowMap`, which every lit material and the light shafts read. Adding or removing a shadow no longer
  recompiles every lit shader: only the map's own pass compiles, in the background, so it no longer freezes the page. New `topAltitudeMeters` on a sun shadow: points above it are sunlit (the clouds give their
  layer's height). Removed: `AtmosphereLight.sunShadows` and the `sunShadows` option of `AerialPerspectiveNode`, which
  now read the map.

## 0.1.0-alpha.7

### Minor Changes

- 06c1983: The volumetric clouds' noise is generated in a worker, so the page no longer spends about a second of its main thread on it (in long tasks of 100 to 250 ms) when the clouds first appear. Where no worker can start, it is generated on the main thread as before, a row at a time. The worker is bundled as `dist/noise-worker.js` and started with `new Worker(new URL(…, import.meta.url))`, which Vite, webpack 5 and Rollup follow; new `CloudOptions.createNoiseWorker` (and `<Clouds createNoiseWorker>`) takes another factory, or null for the main thread, and `createCloudNoiseWorker` starts the package's own.
- b47dff1: The wind now also blows by the earth's date as it changes: scrubbing the time of day carries the clouds as far as the wind would in that time, and back again to the same sky. `windFollowsDate: false` keeps the drift by frame time only.

### Patch Changes

- 80ac933: Shaders can compile in the background: `compileInBackground(material)` marks a material whose GPU pipeline the renderer creates asynchronously (WebGPU's `createRenderPipelineAsync`, or WebGL 2's `KHR_parallel_shader_compile` where the browser has it), skipping its draws until it is ready instead of freezing the frame while the driver compiles it; `onReady` is called once it is. The earth turns it on for its renderer in `update` (`enableBackgroundCompilation` for renderers drawn without an earth). The clouds use it for their render pass, the largest shader of the frame: the layer appears once it has compiled (with a frame requested), the map keeps moving meanwhile, and `quality: 'auto'` measures frames only once the clouds draw.
- f2fa9e0: The clouds' render pass compiles faster again: the three reads of the weather and the heaping along each ray run as a loop in the shader instead of three inlined copies of their noise (16 noise calls in the pass down to 10). The clouds look the same.
- b0d65e5: The clouds' shaders compile much faster: their texture lookups (the coverage map and the volume's 3D noise) read level 0 explicitly instead of with implicit derivatives. Inside the ray marches' loops, a lookup with implicit derivatives made shader compilers unroll the loops, which took seconds per pipeline on WebGPU and over a minute on WebGL 2. The textures have no mipmaps, so the clouds look the same.
- 7fff192: The clouds no longer recompute their wind uniforms every frame while the wind is still, and the diffuse transmittance used in three places of the shader is one shared helper.
- 776055c: The clouds' render pass compiles about three times faster: their fractal noise runs its octaves as a loop in the shader instead of one inlined copy of the noise per octave (shader compilers inline every function). On a desktop GPU the pass took 8 s to compile on WebGPU and 98 s on WebGL 2, freezing the page when the clouds first appeared; now 3 s and 32 s. The lit materials' cloud shadow compiles faster the same way. The clouds look the same.
- 5ef4ce5: `Clouds.setSettings` does nothing when the settings resolve to what the clouds already have, so a weather change that leaves them as they were no longer restarts their settling or asks for a frame. The clouds also let go of their reflection camera when removed, and no longer allocate each frame to update the overcast.

## 0.1.0-alpha.6

## 0.1.0-alpha.5

## 0.1.0-alpha.4

## 0.1.0-alpha.3

### Patch Changes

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

## 0.1.0-alpha.2

### Minor Changes

- 3477773: Cirrus: `cloudType: 'cirrus'` draws thin, high ice streaks drawn out east to west, a flat sheet that lets most light through (`CIRRUS_OPTICAL_DEPTH_SHARE`), for a second layer over the clouds below. The playground's clouds example has a cirrus layer switch (`?cirrus`).
- 3477773: The volumetric clouds (`quality: 'ultra'`) look like cumulus rather than domes: the layer's clouds set the cover of the 3D noise, which forms single clouds with flat bases and tops that narrow into rounded heads, at smaller scales. They shade themselves more (the light scattered many times fades faster into the cloud), and the ground lights their bases.
- 3477773: Stacked cloud layers: two `Clouds` with their own `name` now draw in the right order from any camera height (the layer nearer the camera on top), share the atmosphere's overcast (the light both let through, up to the higher top), and reflect in the sea lowest first.
- 3477773: Cloud types: `cloudType` sets `'stratus'` (a flat, smooth sheet), `'stratocumulus'` (lumpy sheets) or `'cumulus'` (heaped clouds), or `'varied'` (the default) for regions of each over the globe. It shapes the volume at `quality: 'ultra'` and the clouds' heights seen at a slant. `CLOUD_TYPES` and `CloudType` are exported.

### Patch Changes

- f5960bd: Faster volumetric clouds up close (`'ultra'`): the march strides three steps at a time through clear air and steps back into a cloud it lands in, short rays (up or down through the layer) take fewer steps (about one per 80 m, at least 24), and the light march towards the sun takes 2 steps instead of 5 past 12 km from the camera.

## 0.1.0-alpha.1

## 0.1.0-alpha.0

### Minor Changes

- 4866e4b: Clouds take real cloud cover from the app's data: `<CloudCoverageSource>` inside `<Clouds>`, or `clouds.setCoverageMap(new CloudCoverageMap(...))`, with one global plate carrée image (`url`) or tiles at one zoom level stitched once (`tiles: { url, zoom, projection: 'EPSG:3857' | 'EPSG:4326' }`). `channel`, `clearValue` and `overcastValue` turn pixels into cover. The map replaces the procedural weather; the clouds' noise still shapes single clouds in it and the wind drifts it. Until it loads, or if it fails, the weather stays procedural. `clouds.inspect().coverageMap` reports its state.
- a9d1b25: The clouds set the atmosphere's overcast while installed: `sunOcclusion` from their cover over the camera (the coverage
  map's there once loaded, else `coverage`, less what thin clouds let through; new `cloudSunOcclusion`) and
  `overcastTopMeters` to their top, both put back as they were on uninstall or with the new `overcast: false` setting. Their own light ignores the overcast. `CloudCoverageMap`
  gains `coverageAt(latitudeDegrees, longitudeDegrees)`.
- 8afe60b: New package `@earthkit/clouds`: a global cloud layer as a plugin (`new Clouds()`, `<Clouds>` from `@earthkit/clouds/react`), procedural by default with no input. A thin shell at `altitudeMeters`, drawn in the render pipeline's `radiance` stage, with coverage from seeded fractal noise (a weather noise and a cloud noise) that drifts with `windMetersPerSecond`. Under `<Atmosphere>` the clouds are lit by its sun and sky at their height, white on top and grey beneath when thick, with a silver lining, and hazed by the air. Settings: `coverage`, `altitudeMeters`, `densityScale`, `windMetersPerSecond`, `weatherSizeMeters`, `cloudSizeMeters`, `seed`; `quality` `'high'`, `'low'` or `'auto'`.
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
- 223eea1: Faster clouds at `'high'` and `'ultra'`: they are drawn at half the screen's width and height and rebuilt at full
  resolution from the frames before (temporal upscaling, as in Horizon Zero Dawn's clouds), about three times cheaper at
  `'high'` near the layer. `CloudQualityLevel` gains `resolutionScale`; `'low'` keeps drawing every pixel.
- 648a413: Thick clouds: the layer gets a depth, `thicknessMeters` (default 1500, 0 for a flat sheet). Seen at a slant (towards the
  horizon, from a plane, from the ground) each pixel steps through it as through a height field, so dense clouds stand up
  from the layer, hide the gaps behind them and shade down their flanks; from orbit it stays one sample per pixel. Only at
  the `'high'` quality (`CLOUD_QUALITY_LEVELS.high.thicknessSteps`, 12); `'low'` draws a sheet at mid-height. The clouds
  now fade near the layer's base and top and are hidden inside it. At night they are lit by the Moon (`moon` of `getSunAndSkyIlluminanceNode`).
- a35405b: `quality: 'auto'` now picks the volumetric clouds (`'ultra'`) on desktops, and drops to `'high'` for good if the first 90
  frames drawn near the clouds run slower than 50 frames per second (`CLOUD_SLOWEST_FRAME_SECONDS`, `framesTooSlow`).
  Phones keep `'low'`. Pass `quality="high"` for the previous desktop default.
- 3509314: Volumetric clouds: `quality: 'ultra'` (opt-in, never picked by `'auto'`) draws the clouds within 50 km of the camera
  (`CLOUD_VOLUME_RANGE_METERS`) as a 3D volume, the layer's own clouds rounded and carved by 3D Perlin-Worley noise generated
  at startup, lit by the sun, the Moon and the sky with multiple scattering. The camera can fly through them; farther away
  they cross-fade into the layer.

### Patch Changes

- d954891: `coverage` covers that share of the sky with the procedural weather: the weather spreads the local coverage either way
  and clamps it, which drew clear skies cloudier (0.1 covered about a fifth, 0.35 about two fifths) and overcast ones
  clearer. Its mean is now solved for (`weatherCoverageMean`) so that the drawn cover averages `coverage`.
- 2055be1: Faster clouds up close: the steps through the layer's thickness search with the clouds' 3 coarse octaves and read the fine
  octaves once where they stop, instead of every octave at every step (at most about 115 noise reads per pixel near the layer,
  down from about 140).
- b7f10da: Volumetric clouds read more like cumulus: Beer-powder darkens their thin edges and creases turned from the sun, and the
  detail noise frays their bases into wisps while their tops billow.
- ff15d98: The volumetric clouds at `'ultra'` are as white as the far layer: their light scattered many times now counts the orders
  past Wrenninge's four octaves (an isotropic remainder, set so that a thick cloud reflects like the layer), and the sky
  lights them as it does the layer. They drew about three times darker, grey-blue, before.
