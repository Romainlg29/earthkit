---
'@earthkit/globe': patch
---

The atmosphere lights surfaces with less work per pixel: the sunlight, moonlight and skylight at each point (the air's transmittance and the sky's irradiance) are now looked up once per vertex instead of once per pixel, and only the tilt of the sky by the surface's normal stays per pixel. The terrain's fragment shader loses its six transmittance and irradiance lookups and about a quarter of its code; lit surfaces look the same within a few 1/255. A mesh lit by `AtmosphereLight` with triangles tens of kilometres across now gets that light interpolated between its corners: subdivide it. New on `AtmosphereContext`: `getIlluminanceFacingUp` and `getSkyIlluminanceOnNormal`, the two halves of `getSunAndSkyIlluminance`.
