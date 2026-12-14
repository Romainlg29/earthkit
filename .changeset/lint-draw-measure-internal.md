---
'@earthkit/draw': minor
'@earthkit/measure': patch
---

Internal refactor for the strict lint rules. Signatures with more than four parameters changed:

- `ShapeBatch` is now stateful: `pen(color, alpha)` sets the colour and opacity that every shape added after it is drawn in, until the next `pen`. `triangle(first, second, third)`, `circle(center, radius)` and `segment(from, to, width)` take `ShapePoint` objects (`{ x, y }`); `polyline(points, width, pointCount?)` draws the first `pointCount` pairs (all by default).
- `distanceToSegment(point, from, to)` takes `PlanePoint` objects instead of six numbers.
- `refineTriangles({ positions, local, indices }, maximumEdgeMeters, frame)` takes a `RefinableMesh`.
- `ellipseRing(center, { semiMajorAxisMeters, semiMinorAxisMeters, rotationDegrees, steps })` takes an `EllipseOutline`.
- `offsetVertices(feature, paths, offset, { frame, groundHeightMeters })` takes a `VertexOffsetting`.
- `stretchFeature(feature, frame, axis, { fixedMeters, factor })` takes a `StretchAbout`.
- `rotateFeatureAroundAxis(feature, { center, axis, angleDegrees }, groundHeightMeters)` takes an `AxisRotation`.
- `scaleFeatureAlongAxis(feature, { center, axis, factor }, groundHeightMeters)` takes an `AxisScale`.

New exported types: `ShapePoint`, `PlanePoint`, `RefinableMesh`, `EllipseOutline`, `VertexOffsetting`, `StretchAbout`, `AxisRotation`, `AxisScale`.

For subclasses: `SelectMode` keeps its state and collaborators in a protected `state` (the overridable members that the mode's own code still dispatches through are `canEditVertices`, `editsElements`, `showsVertexHandles`, `showsGizmo`, `elementsOf`, `screensOf`, `click`, `pointerCancel`, `liveFeatureIds` and `canExtrude`, plus `selectedFeatureIds`, `setSelection`, `setEditingVertices`, `setElementMode` and `rememberGround`, and the public methods the keyboard calls through the mode: `cancel`, `deleteSelection`, `extrude`, `startTransform`, `selectAllElements` and `clearElementSelection`), and `Draw` keeps its source editing, rendering and input in protected `sourceEditing`, `rendering` and `input`. Public members are unchanged.
