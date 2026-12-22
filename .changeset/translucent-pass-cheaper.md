---
'@earthkit/globe': patch
---

See-through objects drawn after the atmosphere (`TRANSLUCENT_LAYER`: aircraft trails, arcs, flow lines, translucent solids) take 0.4 to 0.9 ms of GPU time on an Apple M4 at 1440x900@2x instead of about 3: their depth is drawn in a target of its own, one sample per pixel, and the multisampled colour is dropped once resolved.
