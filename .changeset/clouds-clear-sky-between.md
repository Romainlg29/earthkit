---
'@earthkit/globe': minor
'@earthkit/clouds': patch
---

The sky between drawn clouds stays clear: `@earthkit/clouds` sets the new `atmosphere.cloudsDrawn` while installed, so the background sky, the sun, the Moon and the stars no longer turn the overcast's grey in the gaps between the clouds. The skylight on the ground and the haze still follow `sunOcclusion`.
