---
'@earthkit/clouds': minor
---

When `quality: 'auto'` gives the volume up on a slow GPU, the clouds near the camera no longer turn into the flat layer. A cheaper stand-in, built only for `'auto'`, reads the volume's own cells along each ray without a march (at most 13 cell reads a pixel, plus the coverage map and the cover's noise where the ray starts and every 20 km along a level ray) and draws the clouds where the volume has them, with their sides shaded from the sun. Measured on an Intel Iris Xe at `'low'` (commit 4e80f90b, minimum step at 0 as now): about 1.3 to 1.8 ms, against 2.3 to 3.3 ms for the volume at half that resolution, and flicker no worse than the volume's. From a plane the cover is lower than the volume's (25 % against 44 % at 2.9 km): level rays are clear between the last read, about 10 to 25 km out, and the far layer, which still draws from 140 km. Tall clouds can look like stacked plates. Shadows and reflections no longer change when the volume is given up.
