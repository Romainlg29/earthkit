---
'@earthkit/globe': patch
'@earthkit/baked-atmosphere': patch
---

Low visibility no longer whites out the sky and the ground: the approximated multiple-scattering table integrates each step's scattering from its transmittance instead of sampling it, which overshot by tens of kilometres per step in thick haze (`fromVisibility` under about 20 km). The lookup textures generate again (`ATMOSPHERE_PRECOMPUTE_VERSION` 3) and the baked ones are re-baked.
