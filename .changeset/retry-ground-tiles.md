---
'@earthkit/globe': patch
---

Ground tiles whose download fails, of a map style or of raster imagery, are asked for again in the background, from half a second later up to a minute apart, instead of leaving the ground bare there. A tile the server does not have (404) is not asked for again.
