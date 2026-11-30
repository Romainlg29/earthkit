---
'@earthkit/weather': minor
---

New package `@earthkit/weather`: one weather setting (a cloud cover, a wind and a haze, from the presets `clear`, `fair`, `hazy`, `overcast` and `storm`) that drives `@earthkit/clouds` (coverage, density, heights, drift), `@earthkit/water` (wind, waves, whitecaps and foam) and the atmosphere's haze (`AtmosphereParameters.fromAerosol`) together. React: `useWeather(settings)` returns the props for `<Clouds>`, `<Water>` and `<Atmosphere>`. Vanilla: `Weather` drives `Clouds` and `Water` plugins with `driveClouds` and `driveWater`.
