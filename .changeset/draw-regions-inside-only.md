---
'@earthkit/draw': patch
---

Draped features send each map region only the triangles, line pieces and points that show in it, not the whole feature: far less to upload for detailed shapes seen up close. Selecting a feature no longer measures all the others again. `ShapeBatch` has a `skipsOutside` setting that does the same for your own shapes.
