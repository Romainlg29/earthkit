---
'@earthkit/scatter': minor
---

No presets: `SCATTER_PRESETS`, `ScatterPresetName`, the `preset` option and `scatter.preset` are removed. Every placement rule is a setting the app passes, each with a default (the former `forest` values); `resolveScatterSettings(settings)` no longer takes a preset. For rocks, pass their rules yourself, such as `slopeDegrees: [12, 65]` and `alignToSurface: 1`.
