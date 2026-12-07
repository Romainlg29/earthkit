---
'@earthkit/globe': patch
---

Zooming out with the mouse wheel or a trackpad near the ground no longer tilts the camera: the globe controls moved it towards looking straight down on each step (about 12° over three wheel steps on a tilted view, more with the pointer towards the horizon). A zoom out now moves straight back from the point under the pointer, keeping heading and pitch, as a zoom in does. Zooming out from the whole globe is unchanged.
