---
'@earthkit/clouds': patch
---

`CloudCoverageMap` converts the stitched map to coverage much faster, with no main-thread stall worth the name: one read of the canvas (kept on the CPU), a table of the coverage curve and one write per pixel in place, then an upload of the data. It was the largest part of loading a map, about 75 times slower before.
