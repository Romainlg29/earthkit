---
'@earthkit/clouds': minor
---

Volumetric clouds stay on more screens: with `quality: 'auto'`, slow frames first lower the resolution they are drawn at, in the steps of `CLOUD_ULTRA_RESOLUTION_SCALES`, before giving the volume up for `'high'` (past `CLOUD_GIVE_UP_FRAME_SECONDS`). When lower ones shorten nothing (a display capped at 30 frames per second), they go back to the first. `clouds.resolutionScale` reads the one in use.
