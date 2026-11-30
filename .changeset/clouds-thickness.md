---
'@earthkit/clouds': minor
---

Thick clouds: the layer gets a depth, `thicknessMeters` (default 1500, 0 for a flat sheet). Seen at a slant (towards the
horizon, from a plane, from the ground) each pixel steps through it as through a height field, so dense clouds stand up
from the layer, hide the gaps behind them and shade down their flanks; from orbit it stays one sample per pixel. Only at
the `'high'` quality (`CLOUD_QUALITY_LEVELS.high.thicknessSteps`, 12); `'low'` draws a sheet at mid-height. The clouds
now fade near the layer's base and top and are hidden inside it. At night they are lit by the Moon (`moon` of `getSunAndSkyIlluminanceNode`).
