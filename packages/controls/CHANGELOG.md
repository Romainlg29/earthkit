# @earthkit/controls

## 0.1.0-beta.10

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.9

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.8

### Patch Changes

- Moving objects no longer allocate: placing one (`Tracks`, `GeographicInstances`, `Anchor`, `toCartesian`) made about 120 bytes of garbage each time, 120 KB a frame for a thousand flights while the camera turned. Wind particles make less too. An instance or an anchor exactly at the north pole now stands upright. Some protected methods of `Tracks`, `Track`, `WindParticles` and `GeographicInstances` changed their arguments, for apps that extend these classes. `clampAboveTerrain` no longer reports a camera already lifted as moved again for a rounding error. ([#474](https://github.com/Romainlg29/earthkit/pull/474))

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

- Gamepads: `FirstPersonController`, `FlyController` and `OrbitTargetController` follow the first connected gamepad with the standard layout. The left stick moves, the right one looks or turns, the right bumper goes faster, and the triggers climb and descend, or move closer and farther in an orbit. `controller.gamepad.enabled = false` turns it off. `GamepadInput` and `GAMEPAD_BUTTONS` are exported for your own controllers. ([#411](https://github.com/Romainlg29/earthkit/pull/411))
- `<Tileset url>` (vanilla `Tileset`, `earth.addTileset`) draws a 3D Tiles tileset (1.0 and 1.1, implicit tiling included): photogrammetry, buildings, point clouds and Gaussian splats, lit and hazed by the atmosphere, on the globe and the flat map. It counts as ground: the camera stays above it, and the pointer, drawing, measuring, anchors and the cameras of `@earthkit/controls` meet it as they meet the terrain (`earth.sampleGroundElevation`). `earth.pickTileset(screen)` reads the feature under a point with its properties. Cesium ion and other sign-ins go through `createPlugins`, and `inspect().tilesets` reports what loaded. ([#416](https://github.com/Romainlg29/earthkit/pull/416))

### Patch Changes

- One conversion from Earth-centred positions to latitude, longitude and height, about 2.5 times faster, shared by the terrain, the labels, drawing and the camera controllers; square roots instead of `Math.hypot` in per-frame code. ([#414](https://github.com/Romainlg29/earthkit/pull/414))
- `OrbitTargetController.distanceMeters` can be set at run time: the camera eased back to the distance it had before. ([#414](https://github.com/Romainlg29/earthkit/pull/414))
- The package includes its `CHANGELOG.md`. ([#428](https://github.com/Romainlg29/earthkit/pull/428))
- `FirstPersonController` no longer sinks under the ground while terrain loads: over coarse tiles it stays above them by as much as they may be wrong, and comes down as finer ones arrive. New: `terrain.sampleElevationErrorMeters(longitudeRadians, latitudeRadians)` says how much the ground there may still move as finer tiles load. ([#420](https://github.com/Romainlg29/earthkit/pull/420))

## 0.1.0-beta.0

### Minor Changes

- 16ce877: Positions are `[longitudeDegrees, latitudeDegrees, heightMeters?]` tuples in the core camera, anchor and geodesy APIs: `MapView` and `MapViewChange` hold a `center` tuple (`camera.jumpTo({ center: [6.86, 45.83], zoom: 12 })`), `CameraView` too, and `project`, `unproject`, `queryTerrainElevation`, `follow`, `orbit`, pointer events, `greatCircleDistanceMeters` and the geocoder's results take or return tuples. `GeographicPosition` is removed.
- 2e4e148: Callbacks are read through React 19.2's `useEffectEvent`, so the `react` peer range starts at 19.2 and an inline arrow function reloads nothing: `createWorker`, `transformRequest` and `onStyleImageMissing` on the sources, `<Terrain material>`, and the event handlers of the hooks and components. `createMaterial` is renamed `material` (`Terrain` option and prop, `TerrainStyle.material`); a new `material` function applies to tiles loaded afterwards, so remount `<Terrain key>` to restyle.

### Patch Changes

- 2e2fdb5: Internal refactor for the strict lint rules, no behaviour change.

  `@earthkit/weather/effects` exports the `DropRay` type: `Precipitation.dropCoverage` (protected) now takes a `DropRay`.
  `@earthkit/compare`: new protected hook `Compare.dragListenersFor` (returns `HandleDragListeners`, now exported).
  `@earthkit/geocoder`: new protected hooks `Geocoder.searchOptionsFor` and `GeoJSONProvider.resultId`.

- a3ab972: `<EarthControls>` takes its features as parts (`EarthControlsKeyboard`, `EarthControlsBoxZoom`, `EarthControlsDoubleClickZoom`, `EarthControlsCooperativeGestures`, `EarthControlsDefaults`), each on while mounted, and `useEarthControls(selector)` reads what is on from anywhere under `<EarthProvider>`; **breaking:** the `keyboard`, `doubleClickZoom`, `boxZoom` and `cooperativeGestures` props are gone. New headless `Navigation*` parts (`NavigationZoomIn`, `NavigationZoomOut`, `NavigationCompass`, `NavigationGroup`, `NavigationScale`, `NavigationView`, `NavigationFullscreen`, `NavigationGeolocate`) ship no CSS.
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

- 647c3b6: Every export now has JSDoc with an `@example` that typechecks against the source (`pnpm check:examples`, and oxlint's `require-jsdoc` and `require-example` fail the build on a missing one).
- f692118: The packages now build for ES2024, and the code follows a strict type-aware lint with no change in behaviour.

## 0.1.0-alpha.7

### Minor Changes

- 95dde0b: New package: camera controllers for the globe on the public `CameraController` interface. `FirstPersonController`
  walks the terrain (`W` `A` `S` `D`, mouse look, optional pointer lock), `FlyController` flies like a drone with a speed
  scaled by the height above the ground, and `OrbitTargetController` orbits a place or follows a moving object. The
  `LookController` base and the `KeyState`, `PointerLook`, `groundHeightMeters` and `clampAboveTerrain` helpers are there
  to write more; `useCameraController` makes one per `<Earth>` for `<EarthControls globe>`. Ships the
  `custom-camera-controller` skill.
