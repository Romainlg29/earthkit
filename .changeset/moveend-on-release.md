---
'@earthkit/globe': patch
---

`moveend`, `zoomend`, `rotateend` and `pitchend` wait for the release of a drag or a pinch: a pause while the pointer still holds the map no longer ends the move (a slow drag fired them many times a second).
