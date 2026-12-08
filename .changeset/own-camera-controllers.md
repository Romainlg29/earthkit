---
'@earthkit/globe': minor
---

The camera controls are our own: `GlobeController` and `FlatMapController` no longer wrap 3DTilesRenderer's
`GlobeControls` and `EnvironmentControls`. A drag keeps the grabbed point under the pointer, the right button (or
`Ctrl` + drag, and `Shift` + drag with box zoom off) turns about the point under the pointer, the wheel and a double click
zoom to the pointer, and a drag let go while moving flings on (`dampingFactor`, 0.15). The camera stays above the
terrain without a raycast per frame. Both extend the new `PointerCameraController`, which an app can extend for a
surface of its own.

What changes for apps:

- The vanilla `EarthControls` and `FlatMapControls` classes are removed. Use `new EarthViewControls(earth)`, then
  `setCamera(camera)` and `attach(element)`. The React `<EarthControls>` keeps its props, with the new feel.
- `Ctrl` + left drag now turns the view (it panned before).
- Damping is on by default for vanilla `EarthViewControls` too (`GlobeControls` had it off): set
  `controls.enableDamping = false` for no fling.
- The pointer meets the terrain and the ellipsoid only, where `GlobeControls` raycast every mesh under the `Earth`. List
  the app's own models in `controls.globe.pickableObjects` (and `controls.flatMap.pickableObjects`) for presses, turns
  and zooms to land on them.
