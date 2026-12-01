---
'@earthkit/scatter': minor
---

Variants: `geometry` takes an array of geometries (and `material` one material or one per geometry), and the new `variant` setting picks one per object, as an expression giving its index (null, the default, picks at random). Variants share one placement, so they never stand on each other; each draws once per tile. `PlacementResult` gains `variantCounts` (objects are grouped by variant), and a tile holding no object has no mesh.
