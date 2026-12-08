---
'@earthkit/globe': patch
---

A material whose `roughnessNode` is a constant of 0.6 or more leaves the sky's mirror reflection out of its shader, and with it the clouds' lookup. The default terrain and building materials now use `roughnessNode = float(1)`: with `@earthkit/clouds` on, the terrain's fragment shader drops from 95 KB to 33 KB of WGSL, compiling faster and running lighter, with the same picture.
