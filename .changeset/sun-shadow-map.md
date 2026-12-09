---
'@earthkit/globe': minor
'@earthkit/clouds': patch
'@earthkit/water': patch
---

Sun shadows (`registerSunShadow`, such as the clouds') are drawn into a cached shadow texture around the camera,
`atmosphere.context.sunShadowMap`, which every lit material and the light shafts read. Adding or removing a shadow no longer
recompiles every lit shader: only the map's own pass compiles, in the background, so it no longer freezes the page. New `topAltitudeMeters` on a sun shadow: points above it are sunlit (the clouds give their
layer's height). Removed: `AtmosphereLight.sunShadows` and the `sunShadows` option of `AerialPerspectiveNode`, which
now read the map.
