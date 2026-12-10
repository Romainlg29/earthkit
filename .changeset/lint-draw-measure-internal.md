---
'@earthkit/draw': minor
'@earthkit/measure': patch
---

Internal refactor for the strict lint rules. Signatures with more than four parameters changed:

- `ShapeBatch`: `pen(color, alpha)` sets the colour first; `triangle(first, second, third)`, `circle(center, radius)`, `segment(from, to, width)` and `polyline(points, width)` take `ShapePoint` objects (`{ x, y }`) and draw in the current pen.
- `distanceToSegment(point, from, to)` takes `PlanePoint` objects instead of six numbers.
- `refineTriangles({ positions, local, indices }, maximumEdgeMeters, frame)` takes a `RefinableMesh`.
- `ellipseRing(center, { semiMajorAxisMeters, semiMinorAxisMeters, rotationDegrees, steps })` takes an `EllipseOutline`.
- `offsetVertices(feature, paths, offset, { frame, groundHeightMeters })` takes a `VertexOffsetting`.
- `stretchFeature(feature, frame, axis, { fixedMeters, factor })` takes a `StretchAbout`.
- `rotateFeatureAroundAxis(feature, { center, axis, angleDegrees }, groundHeightMeters)` takes an `AxisRotation`.
- `scaleFeatureAlongAxis(feature, { center, axis, factor }, groundHeightMeters)` takes an `AxisScale`.
