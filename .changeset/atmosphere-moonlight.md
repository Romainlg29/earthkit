---
'@earthkit/globe': minor
---

The Moon now lights the night: the moonlit sky, the haze and the ground (from the Moon's direction, with its glint on water), scaled by its phase and drawn as a dark-adapted eye sees it once the sun is well below the horizon. By day it is left out with its lookups. New: `moonlightIntensity` on `Atmosphere` and `<Atmosphere>`, `moon` in the shader illuminance (`getSunAndSkyIlluminanceNode`), `NightSky.moonDirection`, `NightSky.moonlight`, `NightSky.updateAdaptation` and `getMoonlightShare`. `Atmosphere.update` now uses its camera, to adapt the moonlight to the sun's elevation there.
