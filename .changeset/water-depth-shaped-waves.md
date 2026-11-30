---
'@earthkit/water': patch
---

Waves shaped by the local depth, per wavelength: where the depth is known (`depthFromElevation` or `bathymetry`), each cascade is weighted at its wind sea's and its swell's energy-weighted mean wavenumbers, the wind's sea by the TMA spectrum (Kitaigorodskii's depth function) and the swell by linear shoaling, so the long waves feel the bottom over the shallows while the short chop runs on; the depth-limited breaking (McCowan) then caps the height the depth left, never damping twice. Deep water and unknown depth are unchanged. New: `kitaigorodskiiDepthFunction`, `windSeaDepthFactor`, `swellDepthFactor`, `cascadeDepthWeight`, `depthShapedHeightRatio`, `breakingFactor`, `WAVE_UNKNOWN_DEPTH_METERS`, `WaveCascade.windMeanWavenumber`, `swellMeanWavenumber`, `swellShare` and `heightVariance`, and `WaveSurface.depthWeights`.
