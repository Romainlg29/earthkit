---
'@earthkit/water': minor
---

Foam left by breaking crests drifts downwind with the surface current (3 % of the wind) and spreads as it fades, carried from frame to frame on the GPU (a semi-Lagrangian gather over a ping-pong buffer). The spreading keeps its rate whatever the frame rate, the resampling's own spread counted per cascade, except where the resampling alone spreads the foam more than asked (the finer cascades in a fresh wind). The bubble cloud the crests drive under the surface shows as a turquoise-white glow under and around the foam, coloured by the water it is seen through.

New: `WaveSurfaceNodes.bubbles` (optional: nodes built by hand still type, and none counts as 0), `bubbleCloudAlbedo`, `WATER_BUBBLE_CLOUD_ALBEDO`, `WATER_BUBBLE_CLOUD_DEPTH_METERS`, `WAVE_FOAM_WIND_DRIFT_SHARE`, `WAVE_FOAM_SPREAD_SHARE`, `WAVE_BUBBLE_LIFETIME_SECONDS`, `WAVE_BUBBLE_SPREAD_SHARE`, `foamStepSeconds`, `foamDiffusionWeight`, `foamTraceFraction`, `foamResampledDiffusionWeight`, `foamGatherWeights` and its `FoamArithmetic`, and a `lifetimeSeconds` parameter on `foamKept` (default `WAVE_FOAM_LIFETIME_SECONDS`).
