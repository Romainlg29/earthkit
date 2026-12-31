# @earthkit/measure

## 0.1.0-beta.10

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.9

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.8

### Minor Changes

- Pass `unitSystem: 'nautical'` to `formatLength` and `formatArea` to label distances in nautical miles and areas in square nautical miles. Smaller measurements use metres and square metres. ([#483](https://github.com/Romainlg29/earthkit/pull/483))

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

- ea72287: Breaking: plugins install through providers. `<EarthProvider plugins>` and `usePlugin` are removed; `createPluginStore` (with `StatefulPlugin`) makes a plugin's provider and selector hook, and `useInstallPlugin` is what a plugin package's own components use. `@earthkit/draw` gets `DrawProvider` and `useDraw(selector)` (state, actions and `instance` in one store, like `useEarth`) and `@earthkit/measure` gets `MeasureProvider` and `useMeasure(selector)`; `useDrawState`, `useMeasureState` are removed, and `useDrawEvent` and `useElevationProfile` read the provider instead of taking an instance.

  Migration: replace `<EarthProvider plugins={[draw]}>` and `useDrawState(draw)` with `<DrawProvider>` inside `<EarthProvider>` and `useDraw(state => state)` (`const [mode, setMode] = useDraw(s => [s.mode, s.setMode])`); `useDraw()` is the `Draw`. Likewise for `Measure`. For any other plugin, `createPluginStore({ name, create })`.

- 2e4e148: Callbacks are read through React 19.2's `useEffectEvent`, so the `react` peer range starts at 19.2 and an inline arrow function reloads nothing: `createWorker`, `transformRequest` and `onStyleImageMissing` on the sources, `<Terrain material>`, and the event handlers of the hooks and components. `createMaterial` is renamed `material` (`Terrain` option and prop, `TerrainStyle.material`); a new `material` function applies to tiles loaded afterwards, so remount `<Terrain key>` to restyle.

### Patch Changes

- 1fcb046: `<EarthProvider>` sits outside `<Canvas>`, owns the vanilla `Earth` and takes its settings (`initialView`, `view`, `viewTransitionSeconds`, `date`, `cameraLimits`, `plugins`), so a panel next to the canvas reads the same map as the components inside it (`useEarth`, `useEarthView`, `useEarthEvent`). `<Earth>` now only connects that instance to the canvas's renderer and frame loop (`renderPipeline` stays on it) and throws `<Earth> must sit inside <EarthProvider>` without one: wrap every `<Canvas>` in `<EarthProvider>` and move the props above onto it. Each provider is its own map, so several fit on one page.
- 3b72275: First beta: every `@earthkit` package moves from the `alpha` to the `beta` dist-tag (`npm i @earthkit/globe@beta`). The
  APIs may still change before 1.0.
- 284821b: Every React component now makes its vanilla instance once per mount with the new `useInstance(create, dependencies)` hook (exported from `@earthkit/globe/react`, for your own components and plugins too), which disposes it on unmount and keeps one live instance through StrictMode's double mount, so `<Earth>`, `<Atmosphere>`, `<Water>`, `<Marker>`, `<Popup>` and the headless controls no longer leak or dispose early. `<Terrain>` and `<Imagery>` build in the commit that mounts their sources, without an extra render, and changing `<Earth initialView>` after mount now warns in development and says to remount with a `key`.
- 647c3b6: Every export now has JSDoc with an `@example` that typechecks against the source (`pnpm check:examples`, and oxlint's `require-jsdoc` and `require-example` fail the build on a missing one).
- f370b30: Internal refactor for the strict lint rules. Signatures with more than four parameters changed:

  - `ShapeBatch` is now stateful: `pen(color, alpha)` sets the colour and opacity that every shape added after it is drawn in, until the next `pen`. `triangle(first, second, third)`, `circle(center, radius)` and `segment(from, to, width)` take `ShapePoint` objects (`{ x, y }`); `polyline(points, width, pointCount?)` draws the first `pointCount` pairs (all by default).
  - `distanceToSegment(point, from, to)` takes `PlanePoint` objects instead of six numbers.
  - `refineTriangles({ positions, local, indices }, maximumEdgeMeters, frame)` takes a `RefinableMesh`.
  - `ellipseRing(center, { semiMajorAxisMeters, semiMinorAxisMeters, rotationDegrees, steps })` takes an `EllipseOutline`.
  - `offsetVertices(feature, paths, offset, { frame, groundHeightMeters })` takes a `VertexOffsetting`.
  - `stretchFeature(feature, frame, axis, { fixedMeters, factor })` takes a `StretchAbout`.
  - `rotateFeatureAroundAxis(feature, { center, axis, angleDegrees }, groundHeightMeters)` takes an `AxisRotation`.
  - `scaleFeatureAlongAxis(feature, { center, axis, factor }, groundHeightMeters)` takes an `AxisScale`.

  New exported types: `ShapePoint`, `PlanePoint`, `RefinableMesh`, `EllipseOutline`, `VertexOffsetting`, `StretchAbout`, `AxisRotation`, `AxisScale`.

  For subclasses: `SelectMode` keeps its state and collaborators in a protected `state` (the overridable members that the mode's own code still dispatches through are `canEditVertices`, `editsElements`, `showsVertexHandles`, `showsGizmo`, `elementsOf`, `screensOf`, `click`, `pointerCancel`, `liveFeatureIds` and `canExtrude`, plus `selectedFeatureIds`, `setSelection`, `setEditingVertices`, `setElementMode` and `rememberGround`, and the public methods the keyboard calls through the mode: `cancel`, `deleteSelection`, `extrude`, `startTransform`, `selectAllElements` and `clearElementSelection`), and `Draw` keeps its source editing, rendering and input in protected `sourceEditing`, `rendering` and `input`. Public members are unchanged.

- f692118: The packages now build for ES2024, and the code follows a strict type-aware lint with no change in behaviour.
- 16ce877: Positions are `[longitudeDegrees, latitudeDegrees, heightMeters?]` tuples in the core camera, anchor and geodesy APIs: `MapView` and `MapViewChange` hold a `center` tuple (`camera.jumpTo({ center: [6.86, 45.83], zoom: 12 })`), `CameraView` too, and `project`, `unproject`, `queryTerrainElevation`, `follow`, `orbit`, pointer events, `greatCircleDistanceMeters` and the geocoder's results take or return tuples. `GeographicPosition` is removed.

## 0.1.0-alpha.7

### Patch Changes

- e3ccb6a: Measuring a path, densifying it and finding a segment's midpoint solve each geodesic once instead of several times, with the same results.

## 0.1.0-alpha.6

## 0.1.0-alpha.5

## 0.1.0-alpha.4

## 0.1.0-alpha.3

## 0.1.0-alpha.2

## 0.1.0-alpha.1

## 0.1.0-alpha.0

### Minor Changes

- db84504: New package: headless measuring on the globe and the flat map. Geodesic distances and areas on the WGS84 ellipsoid,
  live while drawing, the terrain's elevation profile along a line, `useMeasureState` and `useElevationProfile`, and
  `formatLength` / `formatArea` in metric or imperial units.
