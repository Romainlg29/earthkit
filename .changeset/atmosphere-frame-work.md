---
'@earthkit/globe': patch
---

The atmosphere updates its camera uniforms once per render instead of three times, and allocates nothing per frame for the aerial perspective volume. The skylight read-back now restores the renderer's render target, cube face and mip level right after its pass, and no longer resets a render target the app set while the read-back was pending.
