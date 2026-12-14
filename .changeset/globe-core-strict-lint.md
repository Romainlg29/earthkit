---
'@earthkit/globe': minor
'@earthkit/controls': patch
'@earthkit/water': patch
---

Internal refactor of the globe's core, React layer, plugins, controls and view for the strict lint rules, no behaviour change. Changed public signatures:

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
