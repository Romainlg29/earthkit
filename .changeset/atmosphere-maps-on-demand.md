---
'@earthkit/globe': patch
---

The atmosphere's sky layer map (the clouds that glossy surfaces mirror) is drawn only in frames that draw something reflecting it, and the sun shadow map is drawn again once the camera has moved a sixteenth of a cascade's half width, not each texel: panning a cloudy view with nothing glossy in it no longer redraws either map on most frames. `SkyLayerMap.update` now prepares the draw; the map is drawn from within the render, before the first object that reads it.
