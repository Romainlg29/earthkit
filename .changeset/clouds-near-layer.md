---
'@earthkit/clouds': minor
---

When `quality: 'auto'` gives the volume up on a slow GPU, the clouds near the camera stay the volume's own: a sheet read off its cells without a march (a few texture reads a pixel, built only for `'auto'`) draws them, meant to keep the volume's cover, its grey-blue bases and lit heads, from the ground and from a plane near or inside the layer, and their shadows and reflections no longer change. The flat far layer still draws past the volume's reach.
