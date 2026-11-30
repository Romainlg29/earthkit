---
'@earthkit/globe': minor
---

Camera helpers: `earth.camera.follow(target)` keeps a moving marker, model or position at the centre (the user can still zoom, turn and tilt; a drag ends it), `earth.camera.orbit(point)` circles a point slowly, and `fitBounds` / `cameraForBounds` now take GeoJSON or a list of positions as well as a box (`geographicBoundsOf` gives that box, across the antimeridian too). Custom controls call `earth.camera.handleUserInput()`.
