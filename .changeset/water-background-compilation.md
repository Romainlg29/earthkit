---
'@earthkit/water': minor
---

The sea's shaders compile in the background instead of stalling the GPU on the frame the waves start (under WebGPU, its dozens of compute shaders and the wave mesh's large shader were all compiled at once). The CPU's waves draw on the terrain while the GPU simulation compiles, the terrain's sea stands in until the wave mesh's shader is ready, and the depth cache, the surf, wakes and probes start once theirs are. The earth counts them as loading (`earth.whenLoaded()`). `WaveInteraction.compileAsync(renderer)` compiles the wakes' shaders ahead of a first pressure.
