---
'@earthkit/globe': patch
'@earthkit/tracks': patch
'@earthkit/controls': patch
'@earthkit/data-layers': patch
---

Moving objects no longer allocate: placing one (`Tracks`, `GeographicInstances`, `Anchor`, `toCartesian`) made about 120 bytes of garbage each time, 120 KB a frame for a thousand flights while the camera turned. Wind particles make less too. An instance or an anchor exactly at the north pole now stands upright. Some protected methods of `Tracks`, `Track`, `WindParticles` and `GeographicInstances` changed their arguments, for apps that extend these classes. `clampAboveTerrain` no longer reports a camera already lifted as moved again for a rounding error.
