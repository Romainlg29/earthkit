---
'@earthkit/clouds': minor
---

Clouds have a volume at every quality. `'high'` drew domes and `'low'` (phones) a flat sheet; both now draw the same 3D clouds as `'ultra'` near the camera, in fewer steps and fewer pixels, and the camera flies through them. `'auto'` lowers phones too (`CLOUD_LOW_RESOLUTION_SCALES`), and when frames stay slow drops the volume and keeps the quality: `clouds.inspect().volume` reads `'off'`, where `clouds.quality` used to become `'high'`. `highestQuality` caps what `'auto'` picks, for a second layer. A quality named by the app never drops its volume: use `'auto'` on phones, or `thicknessMeters` under 100 for the flat sheet `'low'` drew. Every quality generates the 3D noise in the worker, for the first layer that has a volume. Clouds level with the camera no longer show fur or comb lines along their edges, at any quality.
