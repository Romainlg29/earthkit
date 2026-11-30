---
'@earthkit/clouds': patch
---

Faster clouds up close: the steps through the layer's thickness search with the clouds' coarse octaves under the weather
read at both ends of short rays, and read the fine octaves once where they stop, instead of every octave of both noises at
every step (at most about 140 noise reads per pixel near the layer down to about 60).
