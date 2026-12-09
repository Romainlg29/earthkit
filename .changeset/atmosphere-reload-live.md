---
'@earthkit/globe': patch
---

`atmosphere.reload({ cache, precomputedTextures })` loads the lookup textures again in place, with new loading options,
instead of remounting the atmosphere (which compiled every lit shader again and froze the frame). `atmosphere.standInSky`
(and the `<Atmosphere standInSky>` prop) now turns the stand-in sky off and on at run time without a compile, in an
atmosphere built with one. The playground's loading example applies its switches this way.
