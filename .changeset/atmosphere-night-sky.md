---
'@earthkit/globe': minor
---

The sky now holds the Moon and stars. The Moon is placed by a low-precision ephemeris (seen from the camera, with its phase) at its physical brightness; stars are procedural by default, drawn as a dark-adapted eye sees them, and fade out as the sky brightens. New: the `stars` option of `Atmosphere` and `<Atmosphere>` (`starIntensity`, and `starMap` for an equirectangular star map instead), `Atmosphere.starIntensity`, `NightSky`, and the lunar ephemeris (`getMoonPositionECEF`, `getMoonPositionECI`, `getMoonEclipticCoordinates`, `getMoonIlluminatedFraction`, `MOON_RADIUS_KILOMETERS`).
