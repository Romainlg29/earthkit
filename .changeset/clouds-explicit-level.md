---
'@earthkit/clouds': patch
---

The clouds' shaders compile much faster: their texture lookups (the coverage map and the volume's 3D noise) read level 0 explicitly instead of with implicit derivatives. Inside the ray marches' loops, a lookup with implicit derivatives made shader compilers unroll the loops, which took seconds per pipeline on WebGPU and over a minute on WebGL 2. The textures have no mipmaps, so the clouds look the same.
