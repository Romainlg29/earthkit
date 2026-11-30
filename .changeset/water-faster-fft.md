---
'@earthkit/water': patch
---

Water: the GPU's wave simulation runs in 2 dispatches instead of 4, advancing the spectrum in the row transform and writing the textures and foam from the column transform, with two radix-2 stages per workgroup barrier, in about a quarter of the GPU time on a software rasteriser, with the same waves; `createButterflies` gives way to `createFourierStages`, `fourierStageIndices`, `FOURIER_STAGE_STEPS` and `bitReversed`.
