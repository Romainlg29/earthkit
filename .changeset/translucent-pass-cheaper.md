---
'@earthkit/globe': patch
---

See-through objects drawn after the atmosphere (`TRANSLUCENT_LAYER`: aircraft trails, arcs, flow lines, translucent solids) take less GPU time: their depth is drawn in a target of its own, one sample per pixel, and the multisampled colour is dropped once resolved.
