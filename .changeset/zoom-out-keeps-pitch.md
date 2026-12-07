---
'@earthkit/globe': patch
---

Zooming out with the mouse wheel or a trackpad near the ground no longer tilts the camera: the globe controls turned it towards looking straight down on each step (about 2° to 12° over three wheel steps on a tilted view, more with the pointer towards the horizon). A zoom-out step now raises the camera by the share a zoom-in step takes and keeps the ground under the pointer, so heading and pitch hold. With the pointer close to the horizon, where the ground can no longer stay under it, the camera rises straight up. Zooming out from the whole globe is unchanged.
