# @earthkit/clouds

## 0.1.0-alpha.8

### Minor Changes

- a27eed6: `CloudCoverageMap` converts the stitched map to coverage much faster, with no main-thread stall worth the name: one read of the canvas (kept on the CPU), a table of the coverage curve and one write per pixel in place, then an upload of the data. It was the largest part of loading a map, about 75 times slower before. For subclasses: the protected `toCoverage(pixels, width, clearBeyondMercator)` and `keepCoverageSamples(pixels, width, height)` now take the pixels instead of the canvas.

### Patch Changes

- 172f28a: The ultra quality's volumetric clouds no longer show rings around the camera when seen from above at a slant: the march's strides through clear air could jump past a thin cloud at the end of the ray, for some step counts and not others. A stride now stops at the ray's last step.
- 1fd439c: Fewer freezes on settings changes. The clouds' `shadows` setting is now a uniform once the shadow was on: turning it off and on again compiles nothing, where it rebuilt every lit shader and the frame's composite before. And a render pass that a plugin registers again under the same name (the clouds' quality, a volumetric toggle) now compiles in the background, the previous frame staying on screen, instead of all at once, and the clouds stay drawn while their new shader compiles. Only a pass that goes away, or a new atmosphere, still shows at once.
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
