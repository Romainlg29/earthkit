---
'@earthkit/scatter': minor
---

Spacing between scatters: `avoid` (an option, a `<Scatter>` prop and `setAvoid`) keeps a scatter's objects clear of other scatters' objects, `distanceMeters` apart footprint to footprint (each object's widest reach from its axis at its scale). A tile waits for the avoided scatter's tile, then the worker leaves out the candidates too close (a grid over the other's objects); a tile of the avoided scatter placed again places the avoiding one's again. Compared within a tile. Two scatters avoiding each other are rejected with the fix.
