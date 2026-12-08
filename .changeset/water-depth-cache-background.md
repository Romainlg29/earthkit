---
'@earthkit/water': patch
---

The wave mesh's depth cache draws the terrain with shaders that now compile in the background too: the cache is drawn again once they are ready, and the mesh shows after them, so no part of the sea compiles a shader on the frame it first draws.
