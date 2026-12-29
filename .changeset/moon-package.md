---
'@earthkit/moon': minor
---

New package: the real Moon. `<Moon>` (or the `Moon` plugin) places the atmosphere's Moon to a few arcseconds for `earth.date` (ERFA's `moon98`, IAU 2006 precession, IAU 2000B nutation and the Earth rotation angle), turns it by its libration with the IAU rotation model, draws a map of its surface the app passes (`useMoonMap`; a made-up surface without one) and lights its night side with earthshine (`earthshineIntensity`). No map ships. The ephemeris and orientation functions are exported: `getMoonEclipticPlace`, `getMoonCelestialPosition`, `getMoonTerrestrialPosition`, `getMoonOrientation` and `getLibration`.
