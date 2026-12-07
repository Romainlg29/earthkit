---
'@earthkit/globe': patch
---

Buildings and screen-space labels allocate less each frame: the label collision grid, label projection and extrusion draw state no longer create temporary arrays and closures, and buildings skip refilling their ground heights when a retry found no new terrain.
