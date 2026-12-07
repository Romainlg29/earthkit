---
'@earthkit/water': patch
---

The wave probes of one sea (and so every buoyancy and boat on it) share one compute dispatch and one GPU read-back a frame, instead of one each.
