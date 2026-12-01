# @earthkit/weather

## 0.1.0-alpha.2

## 0.1.0-alpha.1

## 0.1.0-alpha.0

### Minor Changes

- c62c7d3: New package `@earthkit/weather`: one weather setting (a cloud cover, a wind and a haze, from the presets `clear`, `fair`, `hazy`, `overcast` and `storm`) that drives `@earthkit/clouds` (coverage, density, heights, drift), `@earthkit/water` (wind, waves, whitecaps and foam) and the atmosphere's haze (`AtmosphereParameters.fromAerosol`) together. React: `useWeather(settings)` returns the props for `<Clouds>`, `<Water>` and `<Atmosphere>`. Vanilla: `Weather` drives `Clouds` and `Water` plugins with `driveClouds` and `driveWater`.
- 4bdc980: The weather darkens the sky under an overcast through `Atmosphere.sunOcclusion` when no cloud layer is drawn: `useWeather(settings, { cloudLayer: false })` returns `sunOcclusion` (the cloud cover) for `<Atmosphere sunOcclusion>`, `Weather.driveAtmosphere(atmosphere)` sets it on every change, and `sunOcclusionForWeather(state)` gives the value. With a cloud layer drawn (the default), the weather leaves it to `@earthkit/clouds`, which sets it from the clouds over the camera (give the clouds `overcast: false` to let the weather set it instead).
