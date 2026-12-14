---
'@earthkit/globe': patch
---

Internal refactor of the style worker's `MapStyleProcessor` for the strict lint rules, no behaviour change. The class
(internal, not exported from an entry point) now composes collaborators, so its protected members moved:

- `document`, `options`, `hooks`, `layers`, `layerTypes`, `images`, `glyphs`, `colorTable`, `fetchers`, `featureStates` → `state.*` (`ProcessorState`); `acceptFeature`, `featureId`, `stateLayerOf`, `layerNameOf`, `isVectorSource`, `toSourceFeature` → `state.*`
- `rawTiles`, `rawRasterTiles`, `fetchedTiles`, `revalidatedTiles`, `getRawTile`, `dropRawTiles`, `forgetRawRaster`, `rememberRawRaster` → `rawTiles.*` (`RawTileCache`: `getTile`, `dropSource`, `getRasterBytes`)
- `loadSource`, `fetchSource`, `usedSources`, `readsRightSourceType`, `pendingSources`, `failedSources` → `sources.*` (`StyleSources`)
- `addShape`, `lookUpPattern`, `translateGeometry`, `shapeTranslate`, `lineGradientRamp` → `shapes.*` (`ShapeLayers`)
- `placedLabels`, `rememberLabels`, `getPlacedLabels` → `queries.*` (`FeatureQueries`)
- `globalStateOverrides`, `refreshGlobalState` → `globalState.overrides`, `globalState.refresh` (`GlobalState`; the live values are `globalState.values`)
- `applyCommand`, `rebuildForGlobalState`, `layerOrderBySource` → `styleCommands.ts`; `computeSummary`'s parts, `backgroundAt`, `backgroundPatterns` → `styleSummary.ts`;
  `processExtrusionTile` → `extrusionTile.ts`; the draped tile → `drapedTile.ts`; `createSymbolCandidate`, `symbolText`, `loadGlyphs` → `symbolCandidates.ts`;
  `layoutLabels` → `drapedLabels.ts`; `layoutIcon` and the screen symbol layout → `ScreenSymbolLayout`
