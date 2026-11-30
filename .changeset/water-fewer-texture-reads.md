---
'@earthkit/water': patch
---

The wave mesh's pixels read two textures per wave cascade instead of three: the foam texture also carries the shear the whitecaps need (8 reads instead of 12 at every quality level).
