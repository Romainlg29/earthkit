---
'@earthkit/globe': minor
---

The night sky takes a plugin's Moon: `NightSky.moonEphemeris` places the Moon in place of the built-in ephemeris, and `NightSky.moonSurface` gives its reflectance (`MoonSurface`, with `MoonSurfaceInputs`) in place of the plain Lommel-Seeliger sphere; `MOON_LOMMEL_SEELIGER_ALBEDO` is exported. A change to either, or to the star field, bumps `NightSky.revision` (`nightSkyRevision` in `atmosphere.store`) and rebuilds the sky's shader in the background.
