---
'@earthkit/scatter': patch
---

GPU culling packs each tile's objects by distance band, nearest first, so each level of detail draws only its own objects and those crossfading into it: the full geometry no longer runs, collapsed, for every far object. In the scatter example from 180 m the conifers' full mesh runs for 449 objects instead of 8,070.
