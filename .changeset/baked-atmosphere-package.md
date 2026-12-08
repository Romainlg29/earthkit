---
'@earthkit/baked-atmosphere': minor
---

New package, `@earthkit/baked-atmosphere`: the default atmosphere's lookup textures baked into one 3 MB file. Use it with `<Atmosphere precomputedTextures={bakedAtmosphereTexturesUrl}>` and a first visit shows the real sky without generating them. It's a separate package so `@earthkit/globe` stays small.
