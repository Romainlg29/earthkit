---
'@earthkit/globe': patch
---

Stop disposing three's shared full-screen quad geometry when the atmosphere's lookup textures are disposed, which re-uploaded the buffers of every full-screen pass, and dispose the textures' placeholder material.
