---
'@earthkit/water': patch
---

The wave probes of one sea (and so every buoyancy and boat on it) share one compute dispatch and one GPU read-back a frame, instead of one each. `WaveProbePool`, `WaveProbeSlots` and `WaveProbePoolMember` are now exported; `WaveProbe`'s protected `targets`, `readings`, `kernel` and `pending` moved to its `pool` (a `WaveProbePool`).
