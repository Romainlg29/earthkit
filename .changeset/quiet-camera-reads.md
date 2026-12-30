---
'@earthkit/globe': patch
---

Allocate less per frame: reading the camera's view no longer builds scale matrices for each ellipsoid intersection, nor short-lived result objects, and the kept shader pipelines are only walked when one is due for release.
