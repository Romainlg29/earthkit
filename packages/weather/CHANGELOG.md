# @earthkit/weather

## 0.1.0-beta.10

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.9

### Patch Changes

- Lightning bolts keep their least width in screen pixels at any render scale (`resolutionScale` on the render pipeline). ([#517](https://github.com/Romainlg29/earthkit/pull/517))

## 0.1.0-beta.8

### Minor Changes

- Clouds drift in any direction. `windDirectionDegrees` on `<Clouds>` is where the wind blows from (270, from the west, by default), and a weather's clouds follow its whole wind rather than its eastward part. They now move at the wind's speed around the camera, where they were slower away from the equator, and cirrus' fibres lie along the wind. ([#478](https://github.com/Romainlg29/earthkit/pull/478))
- Lightning has a place. The volumetric clouds glow around each flash instead of the whole sky flaring at once, and `<Lightning onFlash onThunder>` (or `addEventListener` on the effect) tell where it is and when its thunder reaches the camera, how loud and how long, for sound. `clouds.createFlash()` puts a light of your own inside the clouds. ([#477](https://github.com/Romainlg29/earthkit/pull/477))
- Storms look like cumulonimbus: a tower about as wide as it is tall with a flanking line of smaller ones, crisp billows, an anvil it flares into, and light that comes in by its sides. A `CloudStorm` is 4500 m in radius by default (3000 before), a `Storm` a third of its height (a quarter before), and a `<StormClouds>` layer has 13 000 m of room (12 000 before). ([#484](https://github.com/Romainlg29/earthkit/pull/484))
- Cold and warm fronts that cross the map as the date moves on: `<FrontClouds>` (`new FrontClouds(clouds, settings)`) gives each cloud layer the front's clouds at its height, with clear sky behind a cold one, and `<SquallLine>` (`squallLine(settings)`) stands a line of storms along it. `<Storm date>` puts a storm at its place and its age at a date of the earth's, and it then lives by that date alone. ([#482](https://github.com/Romainlg29/earthkit/pull/482))
- `<Storm>` (`new Storm(stormClouds, { position })`) is a thunderstorm with a life of its own, inside `<StormClouds>`: it grows, rains, flashes and thunders, spreads an anvil downwind and dies in about two hours, ages with the earth's `date` and moves with the wind. `stormAtAge` gives the same storm at any age as plain numbers. ([#480](https://github.com/Romainlg29/earthkit/pull/480))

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

- `Clouds` draws rain shafts: with `showerVisibilityMeters` finite, grey rain or snow hangs from the thickest cells to the ground, streaked and lit by what the cloud above lets through, seen from below the layer. `cloudSettingsForWeather` sets it on the low layer from the weather's precipitation. ([#406](https://github.com/Romainlg29/earthkit/pull/406))
- More realistic rain. `LensDroplets` draws uneven drops and beads that show the whole scene upside down and tiny, as real
  drops do, and drops that run down the lens (as gravity pulls on the screen), wiping others off and leaving a trail of
  beads. `Precipitation` draws drops of many sizes, a few large ones out of focus near the camera before many fine ones, with
  soft streaks, a little turbulence and uneven showers; snow gets the same depth. The settings
  are the same; the texture the lens reads now has mip levels, and `PRECIPITATION_APPEARANCES.rain` has a larger radius, a longer
  streak and a higher opacity, `snow` a larger radius and a higher opacity (its largest flakes: most are smaller now). ([#410](https://github.com/Romainlg29/earthkit/pull/410))

  Breaking for a subclass of `Precipitation`: the protected `dropCoverage(shell, distanceMeters, ray)` is `dropCoverage(shell, ray)`,
  and includes the fade towards straight up and down.

- The weather presets set the low clouds' `cloudType` (cumulus on fair days, a stratocumulus deck when overcast, stratus under rain and snow) and the layers above them (`cloudLayersAbove`: cirrus over fair weather, altostratus over an overcast or rain). The weather now sets the driven clouds' `cloudType`, so a `cloudType` on a `<Clouds>` holding `<WeatherClouds />` is overridden: set `cloudType` on the weather instead (`'varied'` for the clouds' own mix). Draw a layer above with another `<Clouds>` holding `<WeatherClouds layer={1} />`, or `weather.driveClouds(clouds, { layer: 1 })`; a layer the weather lacks draws nothing. ([#402](https://github.com/Romainlg29/earthkit/pull/402))
- `Lightning` draws cloud-to-ground bolts: `boltShare` of the flashes (0.4 by default) strike 2.5 km to `farthestBoltMeters` (12 km) away as a branching channel from the clouds' base (`cloudBaseMeters`). The weather sets the base to its clouds' altitude and the farthest within its visibility. `buildLightningChannel` builds a seeded channel on its own. ([#405](https://github.com/Romainlg29/earthkit/pull/405))

### Patch Changes

- One conversion from Earth-centred positions to latitude, longitude and height, about 2.5 times faster, shared by the terrain, the labels, drawing and the camera controllers; square roots instead of `Math.hypot` in per-frame code. ([#414](https://github.com/Romainlg29/earthkit/pull/414))
- The light of an overcast over the camera, and the light on the rain and snow, are looked up once per vertex of the full-screen pass instead of at every pixel (`AtmosphereCameraNodes.overcastRadiance`), and the haze's shader is about a quarter shorter. ([#409](https://github.com/Romainlg29/earthkit/pull/409))
- The package includes its `CHANGELOG.md`. ([#428](https://github.com/Romainlg29/earthkit/pull/428))
- The final shader no longer doubles in size with every render pass: a pass's input is written once instead of into both branches of the switch that skips a removed pass. Five passes over the atmosphere went from 5.6 MB of shader code to 0.43 MB, so effects and cloud layers compile much sooner. `LensDroplets` no longer computes the sky, haze and clouds twice per pixel while its drops show. ([#409](https://github.com/Romainlg29/earthkit/pull/409))
- Full-screen passes (FXAA, clouds, `Bloom`, `LensDroplets`) no longer allocate, clear and store a depth buffer nothing reads. ([#409](https://github.com/Romainlg29/earthkit/pull/409))

## 0.1.0-beta.0

### Minor Changes

- a99e5ee: The atmosphere splits into composable parts. Every optional feature is a child of `<Atmosphere>` that is on while mounted: `<AtmosphereStars>`, `<AtmosphereHeightFog>`, `<AtmosphereLightShafts>`, `<AtmosphereAerialPerspectiveVolume>` and `<AtmosphereStandInSky>`. `useAtmosphere(selector)` now reads the atmosphere's state from anywhere under `<EarthProvider>`, a panel outside the canvas included: the flags (`stars`, `heightFog`, `lightShafts`, `aerialPerspectiveVolume`, `standInSky`), `ready`, `lightShaftsReady` and `aerialPerspectiveVolumeReady` (false while the new shader compiles in the background), `instance` and `setHaze` (a live haze, remembered for each atmosphere that mounts later). Gone: the flat props `stars`, `heightFog`, `lightShafts`, `aerialPerspectiveVolume` and `standInSky` of `<Atmosphere>`, and the old `useAtmosphere()` (now `useAtmosphereInstance()`, inside `<Atmosphere>`). `parameters`, `cache`, `precomputedTextures` and the star map are now `initialParameters`, `initialCache`, `initialPrecomputedTextures` and `initialStarMap`, read at mount and warning in development when they change; a new haze goes through `setHaze`. Stars and the stand-in sky are off until their parts are mounted. Vanilla: `Atmosphere.store`, `Atmosphere.lightShafts` and `aerialPerspectiveVolume` are accessors that make a render pipeline rebuild, `Earth.atmosphereStore`. `@earthkit/weather/react` adds `<WeatherHaze>`, which applies a weather's haze live.
- 1793294: One render pipeline: `<RenderPipeline antialiasing dithering>` inside `<Earth>` hosts it, an `<Atmosphere>` inside it is composited and screen effects (`<Bloom>`, `<Precipitation>`, `<Effect>`) inside it register their passes; they throw outside one, stating the fix. `<Atmosphere antialiasing dithering renderPipeline>`, `<Earth renderPipeline>`, `EarthRenderPipelineHost` and `useClaimRenderPipeline` are gone: put `<RenderPipeline>` around the atmosphere and effects, and leave it out to build the pipeline output yourself (an `<Atmosphere>` outside one is not composited). Screen effects get one `active` state in place of `enabled` and `standby` (`effect.active = false` removes the pass; the weather's effects still stand by while there is nothing to draw), and `inspect()` reports `{ active, registered, drawing }`.
- 2e4e148: Callbacks are read through React 19.2's `useEffectEvent`, so the `react` peer range starts at 19.2 and an inline arrow function reloads nothing: `createWorker`, `transformRequest` and `onStyleImageMissing` on the sources, `<Terrain material>`, and the event handlers of the hooks and components. `createMaterial` is renamed `material` (`Terrain` option and prop, `TerrainStyle.material`); a new `material` function applies to tiles loaded afterwards, so remount `<Terrain key>` to restyle.
- 4d4b2a8: `<WeatherProvider>` drives the clouds (`<WeatherClouds>`), the sea (`<WeatherWater>`), the atmosphere's haze, fog and sun occlusion, and the rain, lightning and lens effects; `useWeather(selector)` reads it. The `useWeather` props bag, `WeatherHaze` and `UseWeatherOptions` are removed. `@earthkit/clouds` exports `useCloudsInstance`.

### Patch Changes

- bb971e8: A new haze applies live. `atmosphere.setParameters(parameters)` and new `parameters` on `<Atmosphere>` that change only
  the haze (`fromVisibility`, `fromAerosol`: `HAZE_PARAMETERS`) update uniforms and reload the lookup textures in place.
  Neither the sky's nor the lit materials' shaders compile, so there is no frame freeze; other fields still need a new
  atmosphere. An atmosphere now keeps its own copy of the parameters it is given. `@earthkit/weather`: `weather.driveHaze(atmosphere)`
  applies the weather's haze live; `useWeather`'s `atmosphereKey` changes only with `atmosphereOverrides`, so
  `<Atmosphere parameters={weather.atmosphereParameters}>` needs no key.
- 2e2fdb5: Internal refactor for the strict lint rules, no behaviour change.

  `@earthkit/weather/effects` exports the `DropRay` type: `Precipitation.dropCoverage` (protected) now takes a `DropRay`.
  `@earthkit/compare`: new protected hook `Compare.dragListenersFor` (returns `HandleDragListeners`, now exported).
  `@earthkit/geocoder`: new protected hooks `Geocoder.searchOptionsFor` and `GeoJSONProvider.resultId`.

- 1fcb046: `<EarthProvider>` sits outside `<Canvas>`, owns the vanilla `Earth` and takes its settings (`initialView`, `view`, `viewTransitionSeconds`, `date`, `cameraLimits`, `plugins`), so a panel next to the canvas reads the same map as the components inside it (`useEarth`, `useEarthView`, `useEarthEvent`). `<Earth>` now only connects that instance to the canvas's renderer and frame loop (`renderPipeline` stays on it) and throws `<Earth> must sit inside <EarthProvider>` without one: wrap every `<Canvas>` in `<EarthProvider>` and move the props above onto it. Each provider is its own map, so several fit on one page.
- 3b72275: First beta: every `@earthkit` package moves from the `alpha` to the `beta` dist-tag (`npm i @earthkit/globe@beta`). The
  APIs may still change before 1.0.
- 6d52597: Every export has JSDoc with an `@example` that is typechecked against the source.
- f692118: The packages now build for ES2024, and the code follows a strict type-aware lint with no change in behaviour.
- e054485: Breaking: `<Water>` is a provider. It makes the `Water` plugin and `useWater(selector)` reads its state (resolved settings, which parts are on, `quality`, `setQuality`, `instance`) from anywhere under it; `<Boat>` and `useWaveProbe`, `useWaveBuoyancy` and `useWavePressure` read the sea from it, so the `water` prop, the `water` argument and `<Water ref>` are gone. The sea's parts are children, each on while mounted: `WaterWaves`, `WaterWaveMesh` and `WaterSeafloor` replace the `waves`, `waveMesh`, `depthFromElevation` and `seafloorFromShore` props, and `BoatWake` and `BoatSpray` replace `<Boat wake spray>`. `@earthkit/globe` gets `QuantizedMeshWaterMask` in place of `<QuantizedMeshSource waterMask>`; a React `QuantizedMeshSource` no longer reads the water mask unless that child is mounted (vanilla keeps `waterMask: true`), and `useStableValue` and `useStableCallback`, so option objects and worker factories compare by value instead of through `JSON.stringify`. In core, `Water` is a `StatefulPlugin` (`getState`, `subscribe`) with `setFeature`, and `QuantizedMeshSource` has `setWaterMask`.

  Migration: `<Water ref={setWater} preset="calm" depthFromElevation />` and `<Boat water={water} wake spray />` become `<Water preset="calm"><WaterWaves /><WaterWaveMesh /><WaterSeafloor source="elevation" /><Boat><BoatWake /><BoatSpray /></Boat></Water>`; `<QuantizedMeshSource waterMask>` becomes `<QuantizedMeshSource><QuantizedMeshWaterMask /></QuantizedMeshSource>`; `useWaveBuoyancy(water, hull)` becomes `useWaveBuoyancy(hull)` under `<Water>`; `<Boat longitudeDegrees latitudeDegrees>` becomes `<Boat position={[longitudeDegrees, latitudeDegrees]}>` (and `new Boat({ position })`, `boat.setPosition({ position })`).

## 0.1.0-alpha.7

### Minor Changes

- b2a55b5: Screen effects take a `standby` option: the pass stays registered while the effect has nothing to draw, behind a uniform branch, so turning it on builds no pipeline. The weather's rain and snow, lightning and lens droplets stand by by default, so the first rain or storm no longer hitches.

### Patch Changes

- 14b6738: The precipitation effect drops its pass at an intensity of 0 too and does no per-frame work while its pass is off, catching up with the camera when it comes back; the drops on the lens do none while disabled or at an amount of 0.
- f4dd491: The precipitation effect no longer allocates a wind tuple every frame, and the weather's drivers share one helper to apply their settings.

## 0.1.0-alpha.6

## 0.1.0-alpha.5

## 0.1.0-alpha.4

## 0.1.0-alpha.3

### Minor Changes

- b7a40d8: Lightning and drops on the lens. `Lightning` flashes the sky and the clouds at random (`flashesPerMinute`, seeded),
  flickering and lit from one side; `LensDroplets` puts refracting raindrops on the camera's lens. Both are screen effects
  in `@earthkit/weather/effects` (`<Lightning>`, `<LensDroplets>` in `@earthkit/weather/effects/react`) that drop their pass
  when idle. The weather gains `lightningFlashesPerMinute` (6 in `storm`), `driveLightning`, `driveLensDroplets`,
  `lightningSettingsForWeather` and `lensDropletsSettingsForWeather`, and `useWeather` returns `lightning` and
  `lensDroplets`.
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

## 0.1.0-alpha.1

## 0.1.0-alpha.0

### Minor Changes

- c62c7d3: New package `@earthkit/weather`: one weather setting (a cloud cover, a wind and a haze, from the presets `clear`, `fair`, `hazy`, `overcast` and `storm`) that drives `@earthkit/clouds` (coverage, density, heights, drift), `@earthkit/water` (wind, waves, whitecaps and foam) and the atmosphere's haze (`AtmosphereParameters.fromAerosol`) together. React: `useWeather(settings)` returns the props for `<Clouds>`, `<Water>` and `<Atmosphere>`. Vanilla: `Weather` drives `Clouds` and `Water` plugins with `driveClouds` and `driveWater`.
- 4bdc980: The weather darkens the sky under an overcast through `Atmosphere.sunOcclusion` when no cloud layer is drawn: `useWeather(settings, { cloudLayer: false })` returns `sunOcclusion` (the cloud cover) for `<Atmosphere sunOcclusion>`, `Weather.driveAtmosphere(atmosphere)` sets it on every change, and `sunOcclusionForWeather(state)` gives the value. With a cloud layer drawn (the default), the weather leaves it to `@earthkit/clouds`, which sets it from the clouds over the camera (give the clouds `overcast: false` to let the weather set it instead).
