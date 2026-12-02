---
'@earthkit/water': patch
---

`WaveProbe.setPoints` with the same number of points moves them without dropping their readings, so a probe or a `WaveBuoyancy` that moves every frame (a boat under way) reads the sea; a new number of points still starts afresh.
