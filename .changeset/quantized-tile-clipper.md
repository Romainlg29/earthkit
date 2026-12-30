---
'@earthkit/globe': patch
---

Making a quantized-mesh terrain tile past the source's deepest level (cut from its parent's mesh while the tile is parsed) takes 3 to 5 times less main thread, with the same mesh: only the triangles the cut crosses are clipped, and the skirt's vertices are merged by integer keys instead of strings.
