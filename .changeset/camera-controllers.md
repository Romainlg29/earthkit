---
'@earthkit/globe': minor
---

`EarthViewControls` drives a `CameraController` on the globe and another on the flat map, so an app can bring its own (first-person, drone, game): `new EarthViewControls(earth, { globe: controller })`. Two-finger touch, the keyboard, box zoom, cooperative gestures and the map's accessibility keep working over any controller. The defaults are the new `GlobeController` and `FlatMapController` (`maximumTiltRadians`, `minimumHeightMeters`, `damping`, `doubleClickZoom`), which replace the 3DTilesRenderer controls that `controls.globe` and `controls.flatMap` used to be; `EarthViewControls.maximumGlobeTiltRadians` is now `controls.globe.maximumTiltRadians`. Mouse drags on the globe now stop at the same 80° tilt as touch and the keyboard (81° before).
