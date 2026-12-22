---
'@earthkit/clouds': minor
'@earthkit/globe': minor
---

Clouds up close have torn, wispy edges and relief on their undersides at the `'ultra'` quality. A sea under cumulus now
mirrors the separate clouds and the sky between them, instead of one closed grey deck. `AtmosphereContext.getSkyRadiance`
takes a fourth argument, `layersDrawn`: 1 when your material draws the sky layers over its result, so their gaps stay clear.
