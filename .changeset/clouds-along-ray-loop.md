---
'@earthkit/clouds': patch
---

The clouds' render pass compiles faster again: the three reads of the weather and the heaping along each ray run as a loop in the shader instead of three inlined copies of their noise (16 noise calls in the pass down to 10). The clouds look the same.
