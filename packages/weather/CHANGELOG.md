# @earthkit/weather

## 0.1.0-alpha.8

### Patch Changes

- bb971e8: A new haze applies live. `atmosphere.setParameters(parameters)` and new `parameters` on `<Atmosphere>` that change only
  the haze (`fromVisibility`, `fromAerosol`: `HAZE_PARAMETERS`) update uniforms and reload the lookup textures in place.
  Neither the sky's nor the lit materials' shaders compile, so there is no frame freeze; other fields still need a new
  atmosphere. An atmosphere now keeps its own copy of the parameters it is given. `@earthkit/weather`: `weather.driveHaze(atmosphere)`
  applies the weather's haze live; `useWeather`'s `atmosphereKey` changes only with `atmosphereOverrides`, so
  `<Atmosphere parameters={weather.atmosphereParameters}>` needs no key.

## 0.1.0-alpha.7

### Minor Changes

- b2a55b5: Screen effects take a `standby` option: the pass stays registered while the effect has nothing to draw, behind a uniform branch, so turning it on builds no pipeline. The weather's rain and snow, lightning and lens droplets stand by by default, so the first rain or storm no longer hitches.

### Patch Changes

- 14b6738: The precipitation effect drops its pass at an intensity of 0 too and does no per-frame work while its pass is off, catching up with the camera when it comes back; the drops on the lens do none while disabled or at an amount of 0.
- f4dd491: The precipitation effect no longer allocates a wind tuple every frame, and the weather's drivers share one helper to apply their settings.

## 0.1.0-alpha.6

## 0.1.0-alpha.5

## 0.1.0-alpha.4

## 0.1.0-alpha.3

### Minor Changes

- b7a40d8: Lightning and drops on the lens. `Lightning` flashes the sky and the clouds at random (`flashesPerMinute`, seeded),
  flickering and lit from one side; `LensDroplets` puts refracting raindrops on the camera's lens. Both are screen effects
  in `@earthkit/weather/effects` (`<Lightning>`, `<LensDroplets>` in `@earthkit/weather/effects/react`) that drop their pass
  when idle. The weather gains `lightningFlashesPerMinute` (6 in `storm`), `driveLightning`, `driveLensDroplets`,
  `lightningSettingsForWeather` and `lensDropletsSettingsForWeather`, and `useWeather` returns `lightning` and
  `lensDroplets`.
- 9c492cb: Rain, snow and fog in `@earthkit/weather`. New settings `precipitation`, `precipitationMillimetersPerHour` and
  `fogVisibilityMeters` / `fogAltitudeMeters` / `fogScaleHeightMeters`, new `rain`, `snow` and `foggy` presets (the storm
  now rains), `drivePrecipitation` and `driveHeightFog`, and `useWeather` returns `precipitation` and `heightFog`. The new
  `Precipitation` screen effect (`@earthkit/weather/effects`, `<Precipitation>` in `@earthkit/weather/effects/react`) draws
  the rain or snow around the camera; it needs `@earthkit/postprocessing`, an optional peer.

  `@earthkit/postprocessing`: `ScreenEffect.wantsPass()` drops the pass while an effect has nothing to draw, and
  `useScreenEffect` is exported for components around effects of other packages.

  `@earthkit/globe`: `getHeightAboveEllipsoidMeters` and `getEastNorthUpAxes`, CPU helpers for effects around the camera.
  `@earthkit/clouds` uses the first instead of its own copy.

## 0.1.0-alpha.2

## 0.1.0-alpha.1

## 0.1.0-alpha.0

### Minor Changes

- c62c7d3: New package `@earthkit/weather`: one weather setting (a cloud cover, a wind and a haze, from the presets `clear`, `fair`, `hazy`, `overcast` and `storm`) that drives `@earthkit/clouds` (coverage, density, heights, drift), `@earthkit/water` (wind, waves, whitecaps and foam) and the atmosphere's haze (`AtmosphereParameters.fromAerosol`) together. React: `useWeather(settings)` returns the props for `<Clouds>`, `<Water>` and `<Atmosphere>`. Vanilla: `Weather` drives `Clouds` and `Water` plugins with `driveClouds` and `driveWater`.
- 4bdc980: The weather darkens the sky under an overcast through `Atmosphere.sunOcclusion` when no cloud layer is drawn: `useWeather(settings, { cloudLayer: false })` returns `sunOcclusion` (the cloud cover) for `<Atmosphere sunOcclusion>`, `Weather.driveAtmosphere(atmosphere)` sets it on every change, and `sunOcclusionForWeather(state)` gives the value. With a cloud layer drawn (the default), the weather leaves it to `@earthkit/clouds`, which sets it from the clouds over the camera (give the clouds `overcast: false` to let the weather set it instead).
