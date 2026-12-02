---
'@earthkit/water': minor
---

Wakes: `water.createWavePressure()` (React `useWavePressure`) presses on the sea like a hull and makes the waves a moving
boat makes, from an exact FFT solver of deep-water waves (Tessendorf's eWave) on a square near the camera. The Kelvin
pattern, its narrowing at speed, turns and crossing wakes come out of the physics; the wave mesh draws them with their
foam, and probes and buoyancy feel them. The wind waves' GPU transform is now a shared `fourierPass`.
