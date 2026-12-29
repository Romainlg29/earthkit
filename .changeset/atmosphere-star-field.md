---
'@earthkit/globe': minor
---

The atmosphere's night sky takes a plugin's stars: set a `StarField` as `atmosphere.context.nightSky.starField` and the sky draws it in place of the procedural stars or the star map, dimmed by the air, faded by day and scaled by `starIntensity`. A render pipeline builds the sky's shader again when it changes (`starFieldRevision` in `atmosphere.store`). `SUN_APPARENT_MAGNITUDE` is exported for the stars' brightness.
