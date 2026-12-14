---
'@earthkit/globe': patch
---

Internal refactor of the style worker's `MapStyleProcessor` for the strict lint rules, no behaviour change. The class
(internal, not exported from an entry point) now composes collaborators, so its protected members moved:

- `document`, `options`, `hooks`, `layers`, `layerTypes`, `images`, `glyphs`, `colorTable`, `fetchers`, `featureStates` → `style.*` (`StyleState`)
- `acceptFeature`, `featureId`, `stateLayerOf`, `layerNameOf`, `isVectorSource`, `toSourceFeature` → `style.*`; new `style.source`, `style.stateOf`, `style.featureSource`
- `rawTiles` → `rawTiles.decodedTiles`; `rawRasterTiles`, `rawRasterBytes`, `rawRasterGeneration`, `reportedRasterSources`, `fetchedTiles`, `revalidatedTiles` → `rawTiles.*` (`RawTileCache`)
- `getRawTile(sourceId, x, y, z, signal)` → `rawTiles.getTile({ sourceId, x, y, z }, signal)`; `dropRawTiles` → `rawTiles.dropSource`;
  `forgetRawRaster`, `rememberRawRaster` → `rawTiles.forgetRaster`, `rawTiles.rememberRaster`; the raster fetch in `processRasterTile` → `rawTiles.getRasterBytes`
- `loadSource` → `sources.load`; `fetchSource`, `usedSources`, `readsRightSourceType`, `pendingSources`, `failedSources` → `sources.*` (`StyleSources`)
- `addShape` → `shapes.add`; `lookUpPattern`, `translateGeometry`, `shapeTranslate`, `lineGradientRamp`, `lineGradients`, `warnedLineGradients`,
  `warnedTranslateAnchors`, `translateByLayer` → `shapes.*` (`ShapeLayers`)
- `placedLabels`, `rememberLabels`, `getPlacedLabels` → `queries.*` (`FeatureQueries`, which also answers `querySourceFeatures`)
- `globalState` → `globalState.values`; `globalStateOverrides` → `globalState.overrides`; `refreshGlobalState` → `globalState.refresh` (`GlobalState`)
- `applyCommand`, `rebuildForGlobalState`, `layerOrderBySource` → `styleCommands.ts`
- `computeSummary`'s parts, `summarizeSource`, `backgroundAt`, `backgroundPatterns` → `styleSummary.ts`
- `processExtrusionTile` → `extrusionTile.ts`; the draped part of `processTile` → `processDrapedTile` in `drapedTile.ts`
- `createSymbolCandidate`, `symbolText`, `loadGlyphs` (→ `loadCandidateGlyphs`) and the candidate loop of `processSymbolTile` (→ `collectScreenSymbols`) → `symbolCandidates.ts`
- `layoutLabels` → `layoutDrapedLabels` in `drapedLabels.ts`; `layoutIcon` and the screen label layout → `ScreenSymbolLayout` in `screenSymbolTile.ts`
- module exports: `planePatternMapping`, `TilePlacement` → `tileGeometry.ts`; `iconPaddingPixels` → `layerProperties.ts` (`resolveTokens` is still re-exported)
