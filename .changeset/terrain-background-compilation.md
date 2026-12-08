---
'@earthkit/globe': minor
---

Terrain tiles no longer freeze the page while their shader compiles (the atmosphere's light and the clouds' shadows make it large): a tile's first shader compiles in the background, and the tile appears once it is ready, as it waits for its imagery. A later change of shader still compiles at once, so tiles on screen never disappear. `compileInBackground(material, options)` now takes `{ onReady, onlyBeforeFirstDraw }` in place of a bare `onReady`, and the earth counts as loading (no `load` or `idle` event) while a shader compiles in the background (`backgroundCompilationsPending`, `onBackgroundCompilationSettled`).
