---
'@earthkit/globe': minor
'@earthkit/baked-atmosphere': minor
'@earthkit/clouds': patch
'@earthkit/weather': minor
---

The atmosphere splits into composable parts. Every optional feature is a child of `<Atmosphere>` that is on while mounted: `<AtmosphereStars>`, `<AtmosphereHeightFog>`, `<AtmosphereLightShafts>`, `<AtmosphereAerialPerspectiveVolume>` and `<AtmosphereStandInSky>`. `useAtmosphere(selector)` now reads the atmosphere's state from anywhere under `<EarthProvider>`, a panel outside the canvas included: the flags (`stars`, `heightFog`, `lightShafts`, `aerialPerspectiveVolume`, `standInSky`), `ready`, `lightShaftsReady` and `aerialPerspectiveVolumeReady` (false while the new shader compiles in the background), `instance` and `setHaze` (a live haze, remembered for each atmosphere that mounts later). Gone: the flat props `stars`, `heightFog`, `lightShafts`, `aerialPerspectiveVolume` and `standInSky` of `<Atmosphere>`, and the old `useAtmosphere()` (now `useAtmosphereInstance()`, inside `<Atmosphere>`). `parameters`, `cache`, `precomputedTextures` and the star map are now `initialParameters`, `initialCache`, `initialPrecomputedTextures` and `initialStarMap`, read at mount and warning in development when they change; a new haze goes through `setHaze`. Stars and the stand-in sky are off until their parts are mounted. Vanilla: `Atmosphere.store`, `Atmosphere.lightShafts` and `aerialPerspectiveVolume` are accessors that make a render pipeline rebuild, `Earth.atmosphereStore`. `@earthkit/weather/react` adds `<WeatherHaze>`, which applies a weather's haze live.
