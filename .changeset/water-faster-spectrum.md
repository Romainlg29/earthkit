---
'@earthkit/water': patch
---

A new sea state (wind, fetch, swell, a preset) is about 2.5 times faster to apply: the waves' spectrum is built only over each cascade's band, from wavenumbers, directions and dispersion computed once, with the same results (to rounding). About 27 ms instead of 67 ms on a desktop for the GPU's 256-texel simulation, on the main thread at every change and when the GPU waves start.
