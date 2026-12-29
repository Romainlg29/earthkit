---
'@earthkit/clouds': minor
---

When `quality: 'auto'` gives the volume up on a slow GPU, the clouds near the camera stay the volume's own: its cells, read from cloud to cloud along each ray without a march (at most thirteen texture reads a pixel, built only for `'auto'`), draw them, meant to keep the volume's cover and shapes, its grey-blue bases, lit heads and shaded sides, from the ground and from a plane near or inside the layer, and their shadows and reflections no longer change. The flat far layer still draws past the volume's reach.
