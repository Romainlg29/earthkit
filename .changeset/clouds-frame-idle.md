---
'@earthkit/clouds': patch
---

The clouds no longer recompute their wind uniforms every frame while the wind is still, and the diffuse transmittance used in three places of the shader is one shared helper.
