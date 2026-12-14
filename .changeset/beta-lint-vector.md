---
'@earthkit/globe': patch
---

Refactor the vector renderer for the strict lint rules; the protected API for subclasses of `MapStyleOverlay` and `MapStyle` is reshaped.

`MapStyleOverlay` delegates its protected state and methods to helpers (each a `protected readonly` field):

- `regionDrawer`: the region scene and camera, `scratch` and `getScratch`, the background (`background`, `backgroundPattern`, `backgroundPatternMesh`, `setBackgroundPattern`; `backgroundColor` and `backgroundMaterial` are gone), `shapeMaterials`, `textMaterial`, compile waits (`markForBackgroundCompile`, `waitForCompile`, `waitingForCompile`, `removeCompileListener`) and, in its `offscreen` passes, the offscreen layers (`layerScene`, `layerTarget`, `layerTexture`, `placeholderLayerTarget`, `compositeScene`, `getLayerTarget`; `clearColor` → `regionDrawer.offscreen.clearColor`; `renderWithOffscreenLayers` is gone).
- `regionTextures`: `regions`, `loadingRegions`, `recompositions`, `staleRegions`, `visibleRegions`, `queuedTargets`, `waitedRegions`, `markRegionsStale` (now `markStale`), `recomposeStaleRegions`, `recomposeRegion`, `startRecompositions`, `loadRegion`, `acquireBuckets`, `getDrawnRegions`, and `getQueryTiles` (now `queryTiles`).
- `sync` (`receiveStyleChanges` → `sync.receive`, `snapshotSequence` → `sync.snapshotSequence` (set with `sync.snapshotTaken`), `styleWork` → `sync.styleWork`, `enqueueStyleWork` → `sync.enqueue`, `sendStyleCommands` → folded into `sync.receive`, `sendFeatureStates` → `sync.sendFeatureStates`, `reloadStyle`, `rebuildTiles`, `redrawRegions`, `regionDrawsSource`, `applyStyleResult` and `applyImageChange` → the same names on `sync`, `pruneImageUsers` → `sync.pruneImageUsers`).
- `styleImages` (`imageQueue` → `styleImages.queue`, `imageUsers` → `styleImages.users`, `recordImageUsers` → `styleImages.recordUsers`, `reportedMissingImages` → `styleImages.reportedMissing`; `onStyleImageMissing` is read from the options; `images` and `imagesSent` stay as accessors on the overlay).
- `layerTypes` (`customLayerTypes` → `layerTypes.types`, `heatmap` → `layerTypes.heatmap`, `styleLayerTypes` → `layerTypes.registry`, `layerTypesScheduled` → `layerTypes.scheduled`, `unsubscribeLayerTypes` → `layerTypes.unsubscribe`, `warnedLayerTypes` → `layerTypes.warnedTypes`, `getCustomLayerType` → `layerTypes.get`, `scheduleLayerTypes` → `layerTypes.schedule`, `sendLayerTypes` → `sync.sendLayerTypes`, `pruneCustomLayerTypes` → `layerTypes.prune`, `reportMissingLayerTypes` → `layerTypes.reportMissing`, `layerTypeDefinition` → `layerTypes.definition`, `maximumReachPixelsAt` → `layerTypes.maximumReachPixelsAt`).
- `featureStates` (`featureStateVersion` → `featureStates.version`, `featureBuckets` → `featureStates.colors` and `featureStates.rebuild`, `inFlightVersions` → `featureStates.inFlight`, `countInFlight` → `featureStates.count` (with `beginRequest` and `endRequest`), `pruneFeatureStateChanges` → `featureStates.prune`, `indexFeatures` → `featureStates.index`).
- `tileLayout`: `sourceTileZoom`, `sourceDrawnAt`, `sourceRectangles`, `getSourceRectangles`.

Also on `MapStyleOverlay`:

- `getRegionTiles`, `drawRegion`, `reportMissingImages` and `requireBackend` stay on the overlay, and overriding them still takes effect everywhere. `drawRegion` takes one `RegionContents` (range, level, tiles, buckets) instead of four parameters; `RegionContents`, `RegionTile` and `LoadedBucket` are exported from `@earthkit/globe/vector`.
- Added protected `loadBucket`, `processTile` and `disposeBucket`, the tile cache's load and dispose steps.
- `detachStyle` replaces `unsubscribe`, `removeStyleDataListener` and `detachSourceQueries`.
- `options` holds only `requestHeaders`, `localFontFamily`, `maximumZoom`, `createWorker` and `spritePixelRatio` (no `baseUrl`, `retainedTileBytes`).
- `assertSource` and `querySourceFeaturesInBounds` are module functions now, not methods.
- `queryRenderedFeatures` and `querySourceFeatures` are no longer `async` methods; they still return promises and reject on a wrong source id.
- Disposing the overlay while its worker was starting no longer leaves a main-thread backend running.

On `MapStyle`: its change stream moves to a protected `changeStream` helper (`MapStyleChangeStream`, internal, not exported from the entry) (`listeners`, `pending`, `pendingEvents`, `flushScheduled`, `currentSequence`, `scheduleFlush`, `flush` and `hasListeners` are gone from `MapStyle`); `subscribe`, `sequence`, `emit` and `queueEvent` stay. `resolveResource` is no longer an `async` method; it still returns a promise.
