---
'@earthkit/water': minor
---

`water.gpuTimes` gives the sea's GPU time per pass (the waves' simulation, the depth cache's shore pass, the probes) when the renderer is created with `trackTimestamp: true`, read back every 30 frames. New exports: `WaterGpuTimes`, `WATER_GPU_TIME_RESOLVE_FRAMES`, `computeGroupMilliseconds`, `tracksGpuTimestamps`.
