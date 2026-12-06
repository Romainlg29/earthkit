---
'@earthkit/globe': patch
---

Fix the sky failing to compile when the air has no haze (for example `AtmosphereParameters.fromVisibility(300_000)`): the single Mie scattering extrapolation wrote a non-finite constant into the shader.
