# @earthkit/postprocessing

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

### Minor Changes

- `ColorGrading` takes a `power`: each display channel raised to it, so over 1 deepens the mid tones for a cinematic look (`power={1.15}`) without moving black or white. The add-screen-effects skill shows a filmic grade. ([#394](https://github.com/Romainlg29/earthkit/pull/394))

### Patch Changes

- The package includes its `CHANGELOG.md`. ([#428](https://github.com/Romainlg29/earthkit/pull/428))
- Full-screen passes (FXAA, clouds, `Bloom`, `LensDroplets`) no longer allocate, clear and store a depth buffer nothing reads. ([#409](https://github.com/Romainlg29/earthkit/pull/409))

## 0.1.0-beta.0

### Minor Changes

- 1793294: One render pipeline: `<RenderPipeline antialiasing dithering>` inside `<Earth>` hosts it, an `<Atmosphere>` inside it is composited and screen effects (`<Bloom>`, `<Precipitation>`, `<Effect>`) inside it register their passes; they throw outside one, stating the fix. `<Atmosphere antialiasing dithering renderPipeline>`, `<Earth renderPipeline>`, `EarthRenderPipelineHost` and `useClaimRenderPipeline` are gone: put `<RenderPipeline>` around the atmosphere and effects, and leave it out to build the pipeline output yourself (an `<Atmosphere>` outside one is not composited). Screen effects get one `active` state in place of `enabled` and `standby` (`effect.active = false` removes the pass; the weather's effects still stand by while there is nothing to draw), and `inspect()` reports `{ active, registered, drawing }`.
- 2e4e148: Callbacks are read through React 19.2's `useEffectEvent`, so the `react` peer range starts at 19.2 and an inline arrow function reloads nothing: `createWorker`, `transformRequest` and `onStyleImageMissing` on the sources, `<Terrain material>`, and the event handlers of the hooks and components. `createMaterial` is renamed `material` (`Terrain` option and prop, `TerrainStyle.material`); a new `material` function applies to tiles loaded afterwards, so remount `<Terrain key>` to restyle.

### Patch Changes

- 2e2fdb5: Internal refactor for the strict lint rules, no behaviour change.

  `@earthkit/weather/effects` exports the `DropRay` type: `Precipitation.dropCoverage` (protected) now takes a `DropRay`.
  `@earthkit/compare`: new protected hook `Compare.dragListenersFor` (returns `HandleDragListeners`, now exported).
  `@earthkit/geocoder`: new protected hooks `Geocoder.searchOptionsFor` and `GeoJSONProvider.resultId`.

- 1fcb046: `<EarthProvider>` sits outside `<Canvas>`, owns the vanilla `Earth` and takes its settings (`initialView`, `view`, `viewTransitionSeconds`, `date`, `cameraLimits`, `plugins`), so a panel next to the canvas reads the same map as the components inside it (`useEarth`, `useEarthView`, `useEarthEvent`). `<Earth>` now only connects that instance to the canvas's renderer and frame loop (`renderPipeline` stays on it) and throws `<Earth> must sit inside <EarthProvider>` without one: wrap every `<Canvas>` in `<EarthProvider>` and move the props above onto it. Each provider is its own map, so several fit on one page.
- 3b72275: First beta: every `@earthkit` package moves from the `alpha` to the `beta` dist-tag (`npm i @earthkit/globe@beta`). The
  APIs may still change before 1.0.
- 284821b: Every React component now makes its vanilla instance once per mount with the new `useInstance(create, dependencies)` hook (exported from `@earthkit/globe/react`, for your own components and plugins too), which disposes it on unmount and keeps one live instance through StrictMode's double mount, so `<Earth>`, `<Atmosphere>`, `<Water>`, `<Marker>`, `<Popup>` and the headless controls no longer leak or dispose early. `<Terrain>` and `<Imagery>` build in the commit that mounts their sources, without an extra render, and changing `<Earth initialView>` after mount now warns in development and says to remount with a `key`.
- 6d52597: Every export has JSDoc with an `@example` that is typechecked against the source.
- f692118: The packages now build for ES2024, and the code follows a strict type-aware lint with no change in behaviour.
- ea72287: Breaking: plugins install through providers. `<EarthProvider plugins>` and `usePlugin` are removed; `createPluginStore` (with `StatefulPlugin`) makes a plugin's provider and selector hook, and `useInstallPlugin` is what a plugin package's own components use. `@earthkit/draw` gets `DrawProvider` and `useDraw(selector)` (state, actions and `instance` in one store, like `useEarth`) and `@earthkit/measure` gets `MeasureProvider` and `useMeasure(selector)`; `useDrawState`, `useMeasureState` are removed, and `useDrawEvent` and `useElevationProfile` read the provider instead of taking an instance.

  Migration: replace `<EarthProvider plugins={[draw]}>` and `useDrawState(draw)` with `<DrawProvider>` inside `<EarthProvider>` and `useDraw(state => state)` (`const [mode, setMode] = useDraw(s => [s.mode, s.setMode])`); `useDraw()` is the `Draw`. Likewise for `Measure`. For any other plugin, `createPluginStore({ name, create })`.

## 0.1.0-alpha.7

### Minor Changes

- b2a55b5: Screen effects take a `standby` option: the pass stays registered while the effect has nothing to draw, behind a uniform branch, so turning it on builds no pipeline. The weather's rain and snow, lightning and lens droplets stand by by default, so the first rain or storm no longer hitches.

### Patch Changes

- 193610d: `ColorGrading` drops its render pass at a brightness, contrast and saturation of 1 (the picture as it is, its defaults), as `Bloom` and `Vignette` do at a strength of 0.
- 53a3f3d: `Bloom` and `Vignette` at a strength of 0 now register no render pass, so they cost nothing while they change nothing (`Bloom` no longer allocates its half-float target and blur levels for zero glow).
- 8706fbc: Changing the settings of `Bloom`, `ColorGrading` and `Vignette` now asks for a frame, so the change shows on an on-demand render loop. `<Effect enabled={false}>` no longer adds its pass and removes it again on mount. Effects written on `ScreenEffect` can call the new protected `changed()` after a settings change to do both.

## 0.1.0-alpha.6

## 0.1.0-alpha.5

## 0.1.0-alpha.4

## 0.1.0-alpha.3

### Minor Changes

- 18443c7: New package `@earthkit/postprocessing`: screen effects as plugins. `ScreenEffect` is a small base class (one effect, one render pass, added and removed at runtime, `enabled = false` at no cost) that apps and other packages build their own effects on. `Bloom`, `ColorGrading` and `Vignette` are built on it, each its own plugin, with `<Bloom>`, `<ColorGrading>`, `<Vignette>` and a generic `<Effect effect>` in `@earthkit/postprocessing/react`.
- 9c492cb: Rain, snow and fog in `@earthkit/weather`. New settings `precipitation`, `precipitationMillimetersPerHour` and
  `fogVisibilityMeters` / `fogAltitudeMeters` / `fogScaleHeightMeters`, new `rain`, `snow` and `foggy` presets (the storm
  now rains), `drivePrecipitation` and `driveHeightFog`, and `useWeather` returns `precipitation` and `heightFog`. The new
  `Precipitation` screen effect (`@earthkit/weather/effects`, `<Precipitation>` in `@earthkit/weather/effects/react`) draws
  the rain or snow around the camera; it needs `@earthkit/postprocessing`, an optional peer.

  `@earthkit/postprocessing`: `ScreenEffect.wantsPass()` drops the pass while an effect has nothing to draw, and
  `useScreenEffect` is exported for components around effects of other packages.

  `@earthkit/globe`: `getHeightAboveEllipsoidMeters` and `getEastNorthUpAxes`, CPU helpers for effects around the camera.
  `@earthkit/clouds` uses the first instead of its own copy.
