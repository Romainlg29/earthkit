---
'@earthkit/water': patch
---

Water: the GPU's wave simulation runs in 2 dispatches instead of 18. The row transform advances the spectrum and the column transform writes the textures and the foam, each workgroup transforming a whole row or column in workgroup memory with two radix-2 stages per barrier, instead of one dispatch per stage through the storage buffers. The buffers are read and written far less often, the CPU encodes a frame in a fraction of the time, and a 512 grid now fits WebGPU's workgroup limit. The waves are the same. `createButterflies` gives way to `createFourierStages`, `fourierStageIndices`, `FOURIER_STAGE_STEPS` and `bitReversed`.
