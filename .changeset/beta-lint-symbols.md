---
'@earthkit/globe': patch
---

Refactor the screen labels (`ScreenSymbols`, internal) for the strict lint rules, with no change to placement, collision, fades or occlusion; its protected API for subclasses is reshaped.

`ScreenSymbols` keeps its public methods and delegates to helpers (each a `protected readonly` field):

- `effects` (`SymbolEffectMaterials`): `symbolEffects` → `effects.registry`, `unsubscribeSymbolEffects` → `effects.unsubscribe`, `effectMaterials` → `effects.materials`, `missingEffects` → `effects.missing`, `getEffectMaterial` → `effects.materialFor`; `applySymbolEffects` stays and calls `effects.apply`.
- `projector` (`LabelProjector`): `projectLabels` stays and calls `projector.project`. `layoutLineGlyphs` → `projector.lineGlyphs.layout` (takes `tile, index, scale, heightMeters`; the view, matrix and screen size come from `lineGlyphs.setFrame`), `walkGlyphs` → `projector.lineGlyphs.walk`, `lineGlyphBoxes` → `projector.lineGlyphs.boxes`, `projectPathPoint` → `projector.lineGlyphs.projectPathPoint`, `shiftLineGlyphs` → `projector.lineGlyphs.shift`.
- `occlusion` (`TerrainOcclusion`): `occlusionCursor` → `occlusion.cursor`; `occludeByTerrain` stays and calls `occlusion.occlude`.
- `labelPosition` and `pathPosition` are module functions in `symbols/labelPosition.ts`: `labelPosition(tile, index, flatView, heightMeters)` and `pathPosition(tile, pathPoint, flatView, anchor)`, with `flatView` null on the globe.
- `writeState` stays and calls `writeSymbolState`; `update` and `setTileSymbols` are split into the protected steps `trackCamera`, `choosePyramid`, `isIdle`, `runPass`, `placeLabels`, `createTileMesh`, `collectWaitingTiles` and `releaseTileDrawing`.
- Line label boxes and the per-frame tile choice no longer allocate each frame.
