---
'@earthkit/globe': patch
---

Fixed black and coloured patches (purple, teal, pink) in thick haze or rain on what stands close to the camera, along near-level rays: under about 10 km of visibility the haze's lookup underflowed there and lost blue, then green, then red. The sky's textures for visibility under about 20 km are generated once more, and an `exportTextures` file made for such air must be exported again; the others are still used. The doc of `getSunAndSkyIlluminance` now says to cap an exposure metered from it, as this light falls to nothing at night.
