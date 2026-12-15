---
'@earthkit/weather': minor
---

The weather presets set the low clouds' `cloudType` (cumulus on fair days, a stratocumulus deck when overcast, stratus under rain and snow) and the layers above them (`cloudLayersAbove`: cirrus over fair weather, altostratus over an overcast or rain). The weather now sets the driven clouds' `cloudType`, so a `cloudType` on a `<Clouds>` holding `<WeatherClouds />` is overridden: set `cloudType` on the weather instead (`'varied'` for the clouds' own mix). Draw a layer above with another `<Clouds>` holding `<WeatherClouds layer={1} />`, or `weather.driveClouds(clouds, { layer: 1 })`; a layer the weather lacks draws nothing.
