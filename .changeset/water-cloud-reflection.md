---
'@earthkit/globe': minor
'@earthkit/water': patch
---

The sea reflects the clouds. The atmosphere's light composes the sky layers (`earth.skyLayers`, such as `@earthkit/clouds`) over the sky it mirrors on glossy materials, as `sky * a + rgb`, so `@earthkit/water`'s wave mesh and terrain sea show broken cloud instead of a clear blue: one lookup per glossy pixel, skipped where the mirror ray points into the ground. `AtmosphereLight.skyLayers` is set by the `Earth`, as `sunShadows` is.
