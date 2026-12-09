---
'@earthkit/globe': patch
---

The terrain draws with up to its 10 imagery layer slots on WebGPU again: each layer's UVs took a vertex buffer of their own, and with the terrain's own six attributes a third imagery layer passed WebGPU's limit of 8, so the ground vanished. The layer UVs now share one interleaved buffer. Adding an imagery layer while its tiles are on screen no longer throws from the frame's update (a region with no range yet, or a tile unloaded before the layer reached it).
