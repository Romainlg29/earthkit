---
'@earthkit/globe': patch
---

The frame's main composite (aerial perspective, sky, clouds and the render passes before FXAA, the largest shader of the frame) compiles in the background when the atmosphere or the render passes change (a weather's rain starting, an effect added): the page no longer stalls for half a second or more on an integrated GPU. Meanwhile the previous output stays on screen. The first build still compiles at once, so the sky (or the stand-in sky) shows from the first frame.
