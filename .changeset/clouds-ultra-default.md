---
'@earthkit/clouds': minor
---

`quality: 'auto'` now picks the volumetric clouds (`'ultra'`) on desktops, and drops to `'high'` for good if the first 90
frames drawn near the clouds run slower than 50 frames per second (`CLOUD_SLOWEST_FRAME_SECONDS`, `framesTooSlow`).
Phones keep `'low'`. Pass `quality="high"` for the previous desktop default.
