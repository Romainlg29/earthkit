---
'@earthkit/weather': minor
'@earthkit/postprocessing': minor
'@earthkit/globe': minor
'@earthkit/clouds': patch
---

Rain, snow and fog in `@earthkit/weather`. New settings `precipitation`, `precipitationMillimetersPerHour` and
`fogVisibilityMeters` / `fogAltitudeMeters` / `fogScaleHeightMeters`, new `rain`, `snow` and `foggy` presets (the storm
now rains), `drivePrecipitation` and `driveHeightFog`, and `useWeather` returns `precipitation` and `heightFog`. The new
`Precipitation` screen effect (`@earthkit/weather/effects`, `<Precipitation>` in `@earthkit/weather/effects/react`) draws
the rain or snow around the camera; it needs `@earthkit/postprocessing`, an optional peer.

`@earthkit/postprocessing`: `ScreenEffect.wantsPass()` drops the pass while an effect has nothing to draw, and
`useScreenEffect` is exported for components around effects of other packages.

`@earthkit/globe`: `getHeightAboveEllipsoidMeters` and `getEastNorthUpAxes`, CPU helpers for effects around the camera.
`@earthkit/clouds` uses the first instead of its own copy.
