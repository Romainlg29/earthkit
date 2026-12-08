---
'@earthkit/globe': patch
---

The frame's main composite (aerial perspective, sky, clouds and the render passes before FXAA, the largest shader of the frame) compiles in the background: the page no longer stalls for half a second or more on an integrated GPU on first load, or when the atmosphere or the render passes change. Meanwhile the previous output stays on screen (on first load, the scene as it is, as before the atmosphere is ready).
