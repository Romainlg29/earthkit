---
'@earthkit/globe': patch
---

A ground tile whose download fails, of a map style or of raster imagery, is asked for again after 0.5, 2 and 5 seconds instead of leaving the ground bare there. A tile the server does not have (404) is not asked for again.
