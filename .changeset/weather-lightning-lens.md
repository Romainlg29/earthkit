---
'@earthkit/weather': minor
---

Lightning and drops on the lens. `Lightning` flashes the sky and the clouds at random (`flashesPerMinute`, seeded),
flickering and lit from one side; `LensDroplets` puts refracting raindrops on the camera's lens. Both are screen effects
in `@earthkit/weather/effects` (`<Lightning>`, `<LensDroplets>` in `@earthkit/weather/effects/react`) that drop their pass
when idle. The weather gains `lightningFlashesPerMinute` (6 in `storm`), `driveLightning`, `driveLensDroplets`,
`lightningSettingsForWeather` and `lensDropletsSettingsForWeather`, and `useWeather` returns `lightning` and
`lensDroplets`.
