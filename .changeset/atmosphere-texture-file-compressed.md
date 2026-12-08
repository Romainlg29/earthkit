---
'@earthkit/globe': minor
---

Baked atmosphere textures are about a third of the size: `atmosphere.exportTextures()` now writes a version 2 file, about 3 MB instead of 8.7 MB. The scattering is predicted from its neighbours and split into byte planes (lossless), then gzipped. Serve it as it is (`atmosphere.bin.gz`). `precomputedTextures` decompresses it, or the browser does when the server adds `Content-Encoding: gzip`. Version 1 files still load. New exports: `readAtmosphereTextureFile` (decompress and decode), `gzipAtmosphereTextures` and `isGzipped`.
