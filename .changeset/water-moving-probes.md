---
'@earthkit/water': patch
---

`WaveProbe.setPoints` keeps a point's last reading when it moved under `WAVE_PROBE_KEPT_READING_METERS` (10 m), so a probe or a `WaveBuoyancy` that moves every frame (a boat under way) reads the sea; farther moves and a new number of points still start afresh. A `WavePressure` at 0 Pa with no foam takes no slot and keeps the interactive waves asleep.
