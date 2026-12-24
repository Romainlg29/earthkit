---
'@earthkit/draw': patch
'@earthkit/globe': patch
'@earthkit/water': patch
---

The drawing overlay triangulates a polygon once instead of on every camera move and looks terrain heights up by numbers instead of text; the WebGL2 waves convert to half floats with the browser's own `Float16Array` where it has one; `@earthkit/globe/geodesy` no longer pulls in `3d-tiles-renderer`.
