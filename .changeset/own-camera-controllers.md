---
'@earthkit/globe': minor
---

The camera controls are our own: `GlobeController` and `FlatMapController` no longer wrap 3DTilesRenderer's
`GlobeControls` and `EnvironmentControls`. A drag keeps the grabbed point under the pointer, the right button (or
`Ctrl` + drag) turns about the point under the pointer, the wheel and a double click zoom to the pointer, and a drag let
go while moving flings on (`dampingFactor`, 0.15). The camera stays above the terrain without a raycast per frame.
Both extend the new `PointerCameraController`, which an app can extend for a surface of its own.

Breaking: the vanilla `EarthControls` and `FlatMapControls` classes are removed. Use
`new EarthViewControls(earth)`, then `setCamera(camera)` and `attach(element)` (the React `<EarthControls>` is unchanged).
