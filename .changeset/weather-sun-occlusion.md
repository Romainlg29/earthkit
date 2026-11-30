---
'@earthkit/weather': minor
---

The weather darkens the sky under an overcast through `Atmosphere.sunOcclusion` when no cloud layer is drawn: `useWeather(settings, { cloudLayer: false })` returns `sunOcclusion` (the cloud cover) for `<Atmosphere sunOcclusion>`, `Weather.driveAtmosphere(atmosphere)` sets it on every change, and `sunOcclusionForWeather(state)` gives the value. With a cloud layer drawn (the default), the weather leaves it to `@earthkit/clouds`, which sets it from the clouds over the camera (give the clouds `overcast: false` to let the weather set it instead).
