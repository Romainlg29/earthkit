---
'@earthkit/globe': patch
'@earthkit/boats': patch
'@earthkit/physics': patch
'@earthkit/scatter': patch
'@earthkit/water': patch
---

Less garbage on every frame over cities, labels, boats and scattered objects: terrain height reads, label collisions, the choice of building tiles, the check of what casts shadows, boat spray, wave probes, the ground kept under physics bodies and the GPU culling of scattered objects keep their numbers and lists from one frame to the next.
