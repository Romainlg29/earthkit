---
'@earthkit/globe': patch
---

Less GPU work per pixel: the Sun's and Moon's disks and the atmospheric refraction are computed for sky pixels only, and the scene pass and the map style's regions no longer store their antialiasing samples once resolved (about 32 bytes per pixel of the scene pass, written every frame). `AerialPerspectivePixel` (from `@earthkit/globe/nodes`) lost `celestialDirection` and `sunDisk`: subclasses of the node override its `celestialDirection` and `sunDisk` methods instead (`sunDisk` takes the pixel's angle as a second argument).
