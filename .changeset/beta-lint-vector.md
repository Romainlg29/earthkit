---
'@earthkit/globe': patch
---

Internal refactor for the strict lint rules, no behaviour change

`MapStyleOverlay.drawRegion` (protected, for subclasses) takes the region's range, level, tiles and buckets as one `RegionContents` object (exported from `@earthkit/globe/vector`) instead of four parameters.

`MapStyleOverlay` delegates its protected state to helpers, for subclasses: `regionDrawer` (the scene, camera, scratch and offscreen layer targets, background, shape and text materials, compile waits), `regionTextures` (the region cache, loads, redraws, visibility and query tiles: `regions`, `loadingRegions`, `recompositions`, `staleRegions`, `visibleRegions`, `markRegionsStale`, `recomposeStaleRegions`), `sync` (style changes: `receiveStyleChanges`, `snapshotSequence`, `rebuildTiles`, `redrawRegions`, `applyStyleResult`, `applyImageChange`), `styleImages` (`images`, `imagesSent` and `featureStateChangedAt` stay as accessors; `imageUsers`, `reportedMissingImages`), `layerTypes` (`customLayerTypes`, `heatmap`, `styleLayerTypes`), `featureStates` (`featureStateVersion`, `featureBuckets`) and `tileLayout` (`sourceTileZoom`, `sourceDrawnAt`). `getRegionTiles`, `drawRegion`, `reportMissingImages` and `requireBackend` stay on the overlay; `detachStyle` replaces `unsubscribe`, `removeStyleDataListener` and `detachSourceQueries`.

`MapStyleOverlay.queryRenderedFeatures` and `querySourceFeatures` are no longer `async` methods; they still return promises and reject on a wrong source id.
