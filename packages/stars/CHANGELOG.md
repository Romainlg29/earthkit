# @earthkit/stars

## 0.1.0-beta.10

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.9

### Minor Changes

- `getMeanEclipticToCelestialMatrix` turns the mean ecliptic and equinox of date to the GCRS (IAU 2006 precession, frame bias included). The package now carries ERFA's BSD-3 notice for its nutation series in `LICENSE-ERFA`. ([#513](https://github.com/Romainlg29/earthkit/pull/513))
- New package: the real night sky. `<Stars>` (or the `Stars` plugin) draws a star catalogue's stars in place of the procedural ones, each at its apparent place for `earth.date` (proper motion, IAU 2006 precession, IAU 2000B nutation, the Earth rotation angle and annual aberration, within 0.1″ of ERFA), at its V magnitude and in its colour from B − V. No star data ships: `earthkit-stars-catalogue` writes a file from the Yale Bright Star Catalogue the app obtains (9 096 stars, 170 kB) for `loadStarCatalogue` or `useStarCatalogue`, `StarCatalogue.fromStars` takes the app's own stars, and `createRandomStarCatalogue` makes a believable made-up sky. The astrometry functions are exported. ([#510](https://github.com/Romainlg29/earthkit/pull/510))
