# @earthkit/baked-atmosphere

## 0.1.0-beta.10

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.9

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.8

No changes: released with the other `@earthkit` packages.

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

- a99e5ee: The atmosphere splits into composable parts. Every optional feature is a child of `<Atmosphere>` that is on while mounted: `<AtmosphereStars>`, `<AtmosphereHeightFog>`, `<AtmosphereLightShafts>`, `<AtmosphereAerialPerspectiveVolume>` and `<AtmosphereStandInSky>`. `useAtmosphere(selector)` now reads the atmosphere's state from anywhere under `<EarthProvider>`, a panel outside the canvas included: the flags (`stars`, `heightFog`, `lightShafts`, `aerialPerspectiveVolume`, `standInSky`), `ready`, `lightShaftsReady` and `aerialPerspectiveVolumeReady` (false while the new shader compiles in the background), `instance` and `setHaze` (a live haze, remembered for each atmosphere that mounts later). Gone: the flat props `stars`, `heightFog`, `lightShafts`, `aerialPerspectiveVolume` and `standInSky` of `<Atmosphere>`, and the old `useAtmosphere()` (now `useAtmosphereInstance()`, inside `<Atmosphere>`). `parameters`, `cache`, `precomputedTextures` and the star map are now `initialParameters`, `initialCache`, `initialPrecomputedTextures` and `initialStarMap`, read at mount and warning in development when they change; a new haze goes through `setHaze`. Stars and the stand-in sky are off until their parts are mounted. Vanilla: `Atmosphere.store`, `Atmosphere.lightShafts` and `aerialPerspectiveVolume` are accessors that make a render pipeline rebuild, `Earth.atmosphereStore`. `@earthkit/weather/react` adds `<WeatherHaze>`, which applies a weather's haze live.

### Patch Changes

- 2e2fdb5: Internal refactor for the strict lint rules, no behaviour change.

  `@earthkit/weather/effects` exports the `DropRay` type: `Precipitation.dropCoverage` (protected) now takes a `DropRay`.
  `@earthkit/compare`: new protected hook `Compare.dragListenersFor` (returns `HandleDragListeners`, now exported).
  `@earthkit/geocoder`: new protected hooks `Geocoder.searchOptionsFor` and `GeoJSONProvider.resultId`.

- 1fcb046: `<EarthProvider>` sits outside `<Canvas>`, owns the vanilla `Earth` and takes its settings (`initialView`, `view`, `viewTransitionSeconds`, `date`, `cameraLimits`, `plugins`), so a panel next to the canvas reads the same map as the components inside it (`useEarth`, `useEarthView`, `useEarthEvent`). `<Earth>` now only connects that instance to the canvas's renderer and frame loop (`renderPipeline` stays on it) and throws `<Earth> must sit inside <EarthProvider>` without one: wrap every `<Canvas>` in `<EarthProvider>` and move the props above onto it. Each provider is its own map, so several fit on one page.
- 3b72275: First beta: every `@earthkit` package moves from the `alpha` to the `beta` dist-tag (`npm i @earthkit/globe@beta`). The
  APIs may still change before 1.0.
- f692118: The packages now build for ES2024, and the code follows a strict type-aware lint with no change in behaviour.

## 0.1.0-alpha.7

### Minor Changes

- b4318fb: New package, `@earthkit/baked-atmosphere`: the default atmosphere's lookup textures baked into one 3 MB file. Use it with `<Atmosphere precomputedTextures={bakedAtmosphereTexturesUrl}>` and a first visit shows the real sky without generating them. It's a separate package so `@earthkit/globe` stays small.

### Patch Changes

- 8e0d1bb: Low visibility no longer whites out the sky and the ground: the approximated multiple-scattering table integrates each step's scattering from its transmittance instead of sampling it, which overshot by tens of kilometres per step in thick haze (`fromVisibility` under about 20 km). The lookup textures generate again (`ATMOSPHERE_PRECOMPUTE_VERSION` 3) and the baked ones are re-baked.
