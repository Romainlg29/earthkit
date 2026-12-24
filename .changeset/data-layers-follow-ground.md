---
'@earthkit/data-layers': patch
---

Flow lines and columns on the ground follow loading terrain a few milliseconds per frame, each lifted in its place, instead of all of them being laid again in one frame (over 30 ms with 3000 lines).
