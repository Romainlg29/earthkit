---
'@earthkit/globe': minor
---

An opt-in stand-in sky for the seconds before the atmosphere's lookup textures are ready: `<Atmosphere standInSky>` (or `new Atmosphere({ standInSky: true })`) draws an approximate sky and haze from the first frame, computed on the CPU in a few milliseconds, then fades it and the terrain's lighting into the real ones. `Atmosphere.update` now returns true while that fade runs. `StandInSky` and `STAND_IN_SKY_FADE_MILLISECONDS` are exported.
