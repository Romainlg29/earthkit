---
'@earthkit/globe': minor
---

`RenderPassInputs.requestFrame`: a render pass can ask for another frame where frames are drawn on demand. The built-in see-through pass uses it, so an object that reads the picture under it (`transmission`, `viewportTexture`) shows right on a still map too.
