---
'@earthkit/scatter': minor
---

Per-object control with MapLibre-style expressions: `scale`, `rotationDegrees`, `alignToSurface`, `tiltDegrees`, `tiltDirectionDegrees` and `heightOffsetMeters` take a number, a `[minimum, maximum]` random range or an expression over `elevation`, `slope`, `aspect`, `longitude`, `latitude`, `weight` and `random`, evaluated per object in the placement worker. Rotation 0 now turns each object's +z to the north (the heading was random with no setting); `['random', key]` ties settings together.
