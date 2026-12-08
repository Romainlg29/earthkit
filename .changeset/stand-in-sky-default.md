---
'@earthkit/globe': minor
---

The stand-in sky is now on by default: `<Atmosphere>` and `new Atmosphere()` draw an approximate sky and haze from the first frame while the lookup textures load, then fade into the real sky. Pass `standInSky={false}` (or `new Atmosphere({ standInSky: false })`) to show the scene unhazed over the canvas's clear colour until the textures are ready, as before.
