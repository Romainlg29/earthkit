# @earthkit/postprocessing

## 0.1.0-alpha.8

## 0.1.0-alpha.7

### Minor Changes

- b2a55b5: Screen effects take a `standby` option: the pass stays registered while the effect has nothing to draw, behind a uniform branch, so turning it on builds no pipeline. The weather's rain and snow, lightning and lens droplets stand by by default, so the first rain or storm no longer hitches.

### Patch Changes

- 193610d: `ColorGrading` drops its render pass at a brightness, contrast and saturation of 1 (the picture as it is, its defaults), as `Bloom` and `Vignette` do at a strength of 0.
- 53a3f3d: `Bloom` and `Vignette` at a strength of 0 now register no render pass, so they cost nothing while they change nothing (`Bloom` no longer allocates its half-float target and blur levels for zero glow).
- 8706fbc: Changing the settings of `Bloom`, `ColorGrading` and `Vignette` now asks for a frame, so the change shows on an on-demand render loop. `<Effect enabled={false}>` no longer adds its pass and removes it again on mount. Effects written on `ScreenEffect` can call the new protected `changed()` after a settings change to do both.

## 0.1.0-alpha.6

## 0.1.0-alpha.5

## 0.1.0-alpha.4

## 0.1.0-alpha.3

### Minor Changes

- 18443c7: New package `@earthkit/postprocessing`: screen effects as plugins. `ScreenEffect` is a small base class (one effect, one render pass, added and removed at runtime, `enabled = false` at no cost) that apps and other packages build their own effects on. `Bloom`, `ColorGrading` and `Vignette` are built on it, each its own plugin, with `<Bloom>`, `<ColorGrading>`, `<Vignette>` and a generic `<Effect effect>` in `@earthkit/postprocessing/react`.
- 9c492cb: Rain, snow and fog in `@earthkit/weather`. New settings `precipitation`, `precipitationMillimetersPerHour` and
  `fogVisibilityMeters` / `fogAltitudeMeters` / `fogScaleHeightMeters`, new `rain`, `snow` and `foggy` presets (the storm
  now rains), `drivePrecipitation` and `driveHeightFog`, and `useWeather` returns `precipitation` and `heightFog`. The new
  `Precipitation` screen effect (`@earthkit/weather/effects`, `<Precipitation>` in `@earthkit/weather/effects/react`) draws
  the rain or snow around the camera; it needs `@earthkit/postprocessing`, an optional peer.

  `@earthkit/postprocessing`: `ScreenEffect.wantsPass()` drops the pass while an effect has nothing to draw, and
  `useScreenEffect` is exported for components around effects of other packages.

  `@earthkit/globe`: `getHeightAboveEllipsoidMeters` and `getEastNorthUpAxes`, CPU helpers for effects around the camera.
  `@earthkit/clouds` uses the first instead of its own copy.
