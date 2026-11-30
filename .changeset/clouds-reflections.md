---
'@earthkit/globe': minor
'@earthkit/clouds': minor
---

Sky layers, for clouds in reflections. `@earthkit/globe` adds `context.registerSkyLayer({ name, radiance })` and
`earth.skyLayers`: materials that reflect the sky, such as a sea, read `earth.skyLayers.radiance({ positionKilometers,
direction })` and compose it over the atmosphere's sky as `sky * a + rgb`. Registering or removing a layer rebuilds the
renderer's shaders once, so plugins can be added in either order. `@earthkit/clouds` registers its clouds as one
(`clouds.reflectionRadiance`): the flat layer's shading along the ray, cheap per pixel, with the drawn clouds' coverage,
wind and light.
