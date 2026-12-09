---
'@earthkit/globe': patch
'@earthkit/weather': patch
---

A new haze applies live. `atmosphere.setParameters(parameters)` and new `parameters` on `<Atmosphere>` that change only
the haze (`fromVisibility`, `fromAerosol`: `HAZE_PARAMETERS`) update uniforms and reload the lookup textures in place.
Neither the sky's nor the lit materials' shaders compile, so there is no frame freeze; other fields still need a new
atmosphere. An atmosphere now keeps its own copy of the parameters it is given. `@earthkit/weather`: `weather.driveHaze(atmosphere)`
applies the weather's haze live; `useWeather`'s `atmosphereKey` changes only with `atmosphereOverrides`, so
`<Atmosphere parameters={weather.atmosphereParameters}>` needs no key.
