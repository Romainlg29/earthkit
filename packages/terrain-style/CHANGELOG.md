# @earthkit/terrain-style

## 0.1.0-beta.10

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.9

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.8

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.7

### Minor Changes

- Add `round`, `floor` and `ceil` to terrain style expressions. `round` rounds halves away from zero, matching MapLibre, on both the CPU and GPU paths. ([#465](https://github.com/Romainlg29/earthkit/pull/465))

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

- 2e4e148: Callbacks are read through React 19.2's `useEffectEvent`, so the `react` peer range starts at 19.2 and an inline arrow function reloads nothing: `createWorker`, `transformRequest` and `onStyleImageMissing` on the sources, `<Terrain material>`, and the event handlers of the hooks and components. `createMaterial` is renamed `material` (`Terrain` option and prop, `TerrainStyle.material`); a new `material` function applies to tiles loaded afterwards, so remount `<Terrain key>` to restyle.

### Patch Changes

- 2e2fdb5: Internal refactor for the strict lint rules, no behaviour change.

  `@earthkit/weather/effects` exports the `DropRay` type: `Precipitation.dropCoverage` (protected) now takes a `DropRay`.
  `@earthkit/compare`: new protected hook `Compare.dragListenersFor` (returns `HandleDragListeners`, now exported).
  `@earthkit/geocoder`: new protected hooks `Geocoder.searchOptionsFor` and `GeoJSONProvider.resultId`.

- 1fcb046: `<EarthProvider>` sits outside `<Canvas>`, owns the vanilla `Earth` and takes its settings (`initialView`, `view`, `viewTransitionSeconds`, `date`, `cameraLimits`, `plugins`), so a panel next to the canvas reads the same map as the components inside it (`useEarth`, `useEarthView`, `useEarthEvent`). `<Earth>` now only connects that instance to the canvas's renderer and frame loop (`renderPipeline` stays on it) and throws `<Earth> must sit inside <EarthProvider>` without one: wrap every `<Canvas>` in `<EarthProvider>` and move the props above onto it. Each provider is its own map, so several fit on one page.
- 3b72275: First beta: every `@earthkit` package moves from the `alpha` to the `beta` dist-tag (`npm i @earthkit/globe@beta`). The
  APIs may still change before 1.0.
- 6d52597: Every export has JSDoc with an `@example` that is typechecked against the source.
- f692118: The packages now build for ES2024, and the code follows a strict type-aware lint with no change in behaviour.

## 0.1.0-alpha.7

## 0.1.0-alpha.6

## 0.1.0-alpha.5

## 0.1.0-alpha.4

## 0.1.0-alpha.3

## 0.1.0-alpha.2

## 0.1.0-alpha.1

## 0.1.0-alpha.0

### Minor Changes

- 4aca0a9: New package: stylised terrain with no imagery. Colour the ground per pixel by elevation, slope and aspect with
  MapLibre-style expressions (`step`, `interpolate`, `case`, comparisons, arithmetic) over `['elevation']`, `['slope']`,
  `['slope-percent']` and `['aspect']`, or a preset (`alpine`, `atlas`, `desert`, `monochrome`, `slope-classes`).
  `TerrainStyle`, `useTerrainStyle`, `compileTerrainColor` and `evaluateTerrainExpression` for legends.
- 8a6d2b2: Water on the terrain: `terrainWaterMask`, a TSL node that is 1 on sea and lakes and 0 on land, from the terrain source
  (the quantized-mesh `watermask` extension, now kept instead of dropped, or heights at or below `RasterDemSource`'s new
  `seaLevelMeters`). `RasterDemSource` gains `flattenBelowSeaLevel`, which draws bathymetry (Terrarium) at sea level while
  `terrainElevationMeters` keeps the true depth. `QuantizedMeshSource` gains `waterMask` to skip the mask. Terrain style
  expressions read the mask as `['water']`.
