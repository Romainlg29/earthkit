---
'@earthkit/clouds': patch
---

The clouds' render pass compiles about three times faster: their fractal noise runs its octaves as a loop in the shader instead of one inlined copy of the noise per octave (shader compilers inline every function). On a desktop GPU the pass took 8 s to compile on WebGPU and 98 s on WebGL 2, freezing the page when the clouds first appeared; now 3 s and 32 s. The lit materials' cloud shadow compiles faster the same way. The clouds look the same.
