---
'@earthkit/stars': minor
---

New package: the real night sky. `<Stars>` (or the `Stars` plugin) draws the 9 096 stars of the Yale Bright Star Catalogue in place of the procedural ones, each at its apparent place for `earth.date` (proper motion, IAU 2006 precession, IAU 2000B nutation, the Earth rotation angle and annual aberration, within 0.1″ of ERFA), at its V magnitude and in its colour from B − V. The catalogue ships as `stars.bin.gz` (170 kB, `starCatalogueUrl`, `useStarCatalogue`); `StarCatalogue.fromStars` takes the app's own stars, and the astrometry functions are exported.
