---
'@earthkit/clouds': patch
---

The clouds' shader compiles much faster: the light march towards the sun is a loop in the shader instead of being unrolled seven times inside the volume's march, and the marches' iteration bounds are uniforms, so shader compilers no longer unroll them. The clouds look the same.
