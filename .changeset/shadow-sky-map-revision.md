---
'@earthkit/globe': minor
'@earthkit/clouds': patch
---

The atmosphere's sun shadow map and sky layer map are drawn only when what they hold changed, instead of every frame: `SunShadowDefinition` and `SkyLayerDefinition` take a `revision` (a number that changes when the shadow or the layer would look different; without it, every frame as before). Clouds give theirs: with a 10 m/s wind both maps are drawn about 5 times a second instead of 60.
