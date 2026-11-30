---
'@earthkit/water': minor
---

Surf that refracts: the surf's crests now come in from offshore and bend over the shallows to follow the coast, wrap
round headlands and fan into bays, keeping the swell's phase from offshore, and fade behind land no ray reaches. The
phase is the eikonal `|∇φ| = k(h)` (linear dispersion, `dispersionWavenumber`) solved on the GPU over the depth cache's
map after each redraw (`WaveSurfRefraction`, 32 iterations a frame for 12 frames), with `solveSurfRefraction` as its CPU
reference. New setting `surfDirectionDegrees` (default: the swell's direction when it is the taller, else the wind's),
`WaterState.surfDirectionDegrees`, `WaveMesh.setSurf`'s direction and `WaterGpuTimes.surfRefractionMilliseconds`.

Where a coast crosses the map's open edges, the swell meets it refracted as inside (the edges' ghosts carry the phase
refracted along them); the refracted surf hands over to the fallback by height near the solved square's edge and
crossfades over 1.5 s when a solve is published, and follows the plane when it is laid again.
