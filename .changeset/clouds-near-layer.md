---
'@earthkit/clouds': minor
---

When `quality: 'auto'` gives the volume up on a slow GPU, the clouds near the camera stay the volume's own: its cells, read from cloud to cloud along each ray without a march (at most thirteen texture reads a pixel, built only for `'auto'`), draw them: in the volume's places and about its cover, with sides shaded from the sun, for about 1.3 to 1.8 ms on an Intel Iris Xe at `'low'`, where the volume at half that resolution took 2.3 to 3.3 ms. Tall clouds seen from a plane can still look stacked. Their shadows and reflections no longer change. The flat far layer still draws past the volume's reach.
