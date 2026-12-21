---
'@earthkit/globe': minor
'@earthkit/clouds': patch
---

The sky between drawn clouds stays clear instead of turning the overcast's grey. New `atmosphere.drawnCloudShare` (0 to 1, default 0): how much of the clouds `sunOcclusion` describes is drawn over the sky; the background turns grey for the rest only. `@earthkit/clouds` sets it while installed, so the sky still turns grey where its clouds are fading out near the camera or still compiling. The skylight on the ground and the haze follow `sunOcclusion` as before.
