---
"@earthkit/globe": patch
---

Gaussian splats write their depth with less work: each quad is cut to the part that covers enough of a pixel, so the GPU shades no fragment and skips the hidden ones.
