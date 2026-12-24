---
'@earthkit/globe': patch
---

A skyline keeps its towers a few kilometres from the camera: 3D buildings drawn at zoom 13 are read from the source's zoom 14 tiles, since OpenMapTiles data has no building heights above them (they stood as 8 m slabs). The low ones there keep only their roof, which costs less than the walls did. Feature queries read 3D buildings from the tiles they are drawn from, so a clicked building's id and state are those of the one on screen.
