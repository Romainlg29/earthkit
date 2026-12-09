---
'@earthkit/scatter': minor
---

Levels of detail: `levelsOfDetail` gives each geometry simpler versions (a geometry, and optionally a material) from a distance, each object switching at its own distance with a per-pixel dithered crossfade over `levelOfDetailCrossfade` (0.2 of the switch distance by default). A tile draws only the levels its distances reach, sharing the objects' attributes; `inspect().drawCalls` counts the draws.
