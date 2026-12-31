# @earthkit/draw

## 0.1.0-beta.10

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.9

### Patch Changes

- Draped features send each map region only the triangles, line pieces and points that show in it, not the whole feature: far less to upload for detailed shapes seen up close. Selecting a feature no longer measures all the others again. `ShapeBatch` has a `skipsOutside` setting that does the same for your own shapes. ([#539](https://github.com/Romainlg29/earthkit/pull/539))
- `Draw.setSource` also edits a `GeoJsonSource` whose data is a `ShapeTable`; after the first change the source's `data` reads as GeoJSON. ([#521](https://github.com/Romainlg29/earthkit/pull/521))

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

- The drawing overlay triangulates a polygon once instead of on every camera move and looks terrain heights up by numbers instead of text; the WebGL2 waves convert to half floats with the browser's own `Float16Array` where it has one; `@earthkit/globe/geodesy` no longer pulls in `3d-tiles-renderer`. ([#409](https://github.com/Romainlg29/earthkit/pull/409))
- One conversion from Earth-centred positions to latitude, longitude and height, about 2.5 times faster, shared by the terrain, the labels, drawing and the camera controllers; square roots instead of `Math.hypot` in per-frame code. ([#414](https://github.com/Romainlg29/earthkit/pull/414))
- The package includes its `CHANGELOG.md`. ([#428](https://github.com/Romainlg29/earthkit/pull/428))

## 0.1.0-beta.0

### Minor Changes

- bf8e76d: Exports by subpath: `@earthkit/globe` keeps the everyday API and the rest moves to `/nodes`, `/rendering`, `/plugin`, `/atmosphere`, `/tiles`, `/vector` and `/geodesy`; `@earthkit/water/physics` and `/nodes`, `@earthkit/draw/geometry`, `@earthkit/boats/hull` and `@earthkit/scatter/placement` hold the rest of the plugin packages' names, and the root no longer re-exports them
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

- ea72287: Breaking: plugins install through providers. `<EarthProvider plugins>` and `usePlugin` are removed; `createPluginStore` (with `StatefulPlugin`) makes a plugin's provider and selector hook, and `useInstallPlugin` is what a plugin package's own components use. `@earthkit/draw` gets `DrawProvider` and `useDraw(selector)` (state, actions and `instance` in one store, like `useEarth`) and `@earthkit/measure` gets `MeasureProvider` and `useMeasure(selector)`; `useDrawState`, `useMeasureState` are removed, and `useDrawEvent` and `useElevationProfile` read the provider instead of taking an instance.

  Migration: replace `<EarthProvider plugins={[draw]}>` and `useDrawState(draw)` with `<DrawProvider>` inside `<EarthProvider>` and `useDraw(state => state)` (`const [mode, setMode] = useDraw(s => [s.mode, s.setMode])`); `useDraw()` is the `Draw`. Likewise for `Measure`. For any other plugin, `createPluginStore({ name, create })`.

- 16ce877: Positions are `[longitudeDegrees, latitudeDegrees, heightMeters?]` tuples in the core camera, anchor and geodesy APIs: `MapView` and `MapViewChange` hold a `center` tuple (`camera.jumpTo({ center: [6.86, 45.83], zoom: 12 })`), `CameraView` too, and `project`, `unproject`, `queryTerrainElevation`, `follow`, `orbit`, pointer events, `greatCircleDistanceMeters` and the geocoder's results take or return tuples. `GeographicPosition` is removed.
- 2e4e148: Callbacks are read through React 19.2's `useEffectEvent`, so the `react` peer range starts at 19.2 and an inline arrow function reloads nothing: `createWorker`, `transformRequest` and `onStyleImageMissing` on the sources, `<Terrain material>`, and the event handlers of the hooks and components. `createMaterial` is renamed `material` (`Terrain` option and prop, `TerrainStyle.material`); a new `material` function applies to tiles loaded afterwards, so remount `<Terrain key>` to restyle.

### Patch Changes

- 5ba7071: Per-frame paths no longer allocate: the imagery compositor's frame tasks and `prioritize`, label placement's own work (its collision grid, sort, fades and distances; its caller still allocates a little per frame), the camera's unplaced check, and the draw hit test's own work (the app's `project` callback still allocates per vertex).
- 2ac006d: `<AnchorHtml position>` places your own HTML at a place, `<Anchor position>` holds three.js children, and `useAnchorDrag` drags either; the library draws no markup and injects no CSS. Positions are `[longitudeDegrees, latitudeDegrees, heightMeters]` tuples, also in core: the core `GeographicAnchor` is now `Anchor` (`earth.createAnchor(position)`, `anchor.setPosition(position)`) and `AnchorHtml` is its DOM twin. `Marker`, `Popup`, `useMarker`, `defaultOverlayStyles` and the `earthkit-*` CSS classes and variables are gone: render a popup as an `<AnchorHtml>` while something is selected. `Geocoder` no longer takes `marker` or `markerContainer`: draw the selection from its state.
- 1fcb046: `<EarthProvider>` sits outside `<Canvas>`, owns the vanilla `Earth` and takes its settings (`initialView`, `view`, `viewTransitionSeconds`, `date`, `cameraLimits`, `plugins`), so a panel next to the canvas reads the same map as the components inside it (`useEarth`, `useEarthView`, `useEarthEvent`). `<Earth>` now only connects that instance to the canvas's renderer and frame loop (`renderPipeline` stays on it) and throws `<Earth> must sit inside <EarthProvider>` without one: wrap every `<Canvas>` in `<EarthProvider>` and move the props above onto it. Each provider is its own map, so several fit on one page.
- 3b72275: First beta: every `@earthkit` package moves from the `alpha` to the `beta` dist-tag (`npm i @earthkit/globe@beta`). The
  APIs may still change before 1.0.
- 284821b: Every React component now makes its vanilla instance once per mount with the new `useInstance(create, dependencies)` hook (exported from `@earthkit/globe/react`, for your own components and plugins too), which disposes it on unmount and keeps one live instance through StrictMode's double mount, so `<Earth>`, `<Atmosphere>`, `<Water>`, `<Marker>`, `<Popup>` and the headless controls no longer leak or dispose early. `<Terrain>` and `<Imagery>` build in the commit that mounts their sources, without an extra render, and changing `<Earth initialView>` after mount now warns in development and says to remount with a `key`.
- 647c3b6: Every export now has JSDoc with an `@example` that typechecks against the source (`pnpm check:examples`, and oxlint's `require-jsdoc` and `require-example` fail the build on a missing one).
- f692118: The packages now build for ES2024, and the code follows a strict type-aware lint with no change in behaviour.

## 0.1.0-alpha.7

### Patch Changes

- cac330b: Fixed the double-click zoom staying switched off after the selected features were deleted, removed with `removeFeatures` or `clear`, or undone away. It now comes back as soon as nothing is selected.
- 2ce3e85: Hovering over a feature no longer copies every ring of its polygon to test the pointer against it, and the gizmo's hit test no longer builds throwaway arrays, so hovering a large polygon is lighter. The select and drawing modes also share small protected helpers for the gizmo size, starting a drag and remembering a tapped height.
- 57c49f1: Hovering a selected feature in the select mode does less work: one hit test input per pointer event and view, and each feature version's vertex and midpoint handles computed once instead of every frame.
- 4ccc353: New in `@earthkit/globe`: allocation-free geodesy helpers on plain numbers, `greatCircleDistanceMeters`, `EARTH_MEAN_RADIUS_METERS`, `geodeticToEarthCentered`, `earthCenteredToGeodetic` (with `GeodeticRadians`), `meridianRadiusOfCurvatureMeters` and `primeVerticalRadiusOfCurvatureMeters`. Draw, geocoder, water and boats now use them instead of their own copies, with the same results (positions differ only in the last floating-point digits, well under a micrometre).

## 0.1.0-alpha.6

## 0.1.0-alpha.5

## 0.1.0-alpha.4

## 0.1.0-alpha.3

## 0.1.0-alpha.2

## 0.1.0-alpha.1

## 0.1.0-alpha.0

### Minor Changes

- 74f8a91: `draw.setSource(geoJsonSource)` (or `new Draw({ source })`) edits a GeoJSON source in place: Draw holds the source's own
  features, with no second copy, writes each change back with `updateData` on release, and hides the feature it edits from
  the source's tiles meanwhile. New `GeoJsonSource.setHiddenFeatureIds`: leaves features out of the tiles while they stay
  in the data, redrawing only around them, with no tiling again. A tap in the select mode now projects only the features
  near it, so selecting stays fast in large data sets.
- 09c98c6: Extrude goes further in edit mode, as Blender's E: a line becomes a wall (pick any of it, A then E), picked edges grow
  faces straight up (a wall's top edges stack another storey), several faces extrude together as one region, and every
  edge or vertex of a face picked picks the face. What extrude made stays picked, with the move gizmo over it. New:
  `extrudeMeshFaces`, `extrudeMeshEdges`.
- 143a0c3: Edit mode picks several elements, as in Blender: Shift+tap adds or removes one, A (`draw.selectAllElements()`) picks
  them all and Alt+A (`draw.clearElementSelection()`) none, and dragging a picked element moves every picked one. What is
  picked shows a move gizmo, so a single vertex of a line, polygon or solid moves straight up, east or north (also G then
  X, Y or Z). Delete removes every picked vertex of a line or polygon. New: `offsetVertices`, `state.pickedElementCount`.
- 8c6e8ee: First release under the `@earthkit` scope: `react-three-earth` is now `@earthkit/globe` (vanilla at the root,
  React at `@earthkit/globe/react`) and `react-three-earth-draw` is now `@earthkit/draw`.
