---
'@earthkit/globe': patch
---

Zooming no longer lags: the camera reads the terrain under the screen centre once per camera position instead of once per reader (the scale bar, the compass, the limits and the app's `getView` asked again each frame, each a raycast through the tiles), and on the flat map it reads the relief from the tiles' meshes instead of three raycasts per read.
