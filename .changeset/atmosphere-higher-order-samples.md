---
'@earthkit/globe': minor
---

`AtmosphereParameters.higherOrderScatteringDensityAngularSamples` samples fewer directions for the third and higher scattering orders, for a faster first generation of the lookup textures: 6 is about 13% faster with the scattering 0.4% off on average, 4 about 18% faster and 1.1% off. The default, 8, generates the same textures as before (the cache regenerates them once, since the parameters are its key).
