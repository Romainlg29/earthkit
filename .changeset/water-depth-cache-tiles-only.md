---
'@earthkit/globe': patch
'@earthkit/water': patch
---

`Terrain.renderTiles` walks only the terrain's tiles, not the whole scene, so the sea's depth cache no longer pays for every label, building and marker when it refreshes; the water's adaptive quality steps down below 50 frames a second instead of 30.
