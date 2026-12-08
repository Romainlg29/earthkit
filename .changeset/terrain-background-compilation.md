---
'@earthkit/globe': minor
---

Terrain tiles no longer freeze the page while their first shader compiles (the atmosphere's light and the clouds' shadows make it large): it compiles in the background, and the first tiles appear once it is ready, as they wait for their imagery. Once a tile is drawn, a change of shader compiles at once as before, so tiles on screen never disappear. `compileInBackground(material, options)` now takes `{ onReady, onlyBeforeFirstDraw }` (`true`, or a `BackgroundCompilationGroup` shared by materials such as a terrain's tiles) in place of a bare `onReady`. The earth counts as loading (no `load` or `idle` event) while a shader compiles in the background (`backgroundCompilationsPending`, `onBackgroundCompilationSettled`).
