---
'@earthkit/globe': minor
---

The atmosphere's lookup textures can be precomputed, opt-in: `atmosphere.exportTextures()` writes them to one file (about 8.5 MB, half-float scattering) and `<Atmosphere precomputedTextures="/atmosphere.bin">` (or `new Atmosphere({ precomputedTextures })`, a URL or the bytes) loads it on first visits instead of generating them. A file serves only the parameters and library version it was made with; otherwise the textures generate as before, with a warning. `encodeAtmosphereTextures` and `decodeAtmosphereTextures` are exported, and `atmosphere.loadedFromPrecomputed` tells whether the file was used.
