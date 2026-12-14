---
'@earthkit/globe': minor
'@earthkit/draw': minor
'@earthkit/geocoder': minor
'@earthkit/controls': minor
'@earthkit/measure': patch
---

Positions are `[longitudeDegrees, latitudeDegrees, heightMeters?]` tuples in the core camera, anchor and geodesy APIs: `MapView` and `MapViewChange` hold a `center` tuple (`camera.jumpTo({ center: [6.86, 45.83], zoom: 12 })`), `CameraView` too, and `project`, `unproject`, `queryTerrainElevation`, `follow`, `orbit`, pointer events, `greatCircleDistanceMeters` and the geocoder's results take or return tuples. `GeographicPosition` is removed.
