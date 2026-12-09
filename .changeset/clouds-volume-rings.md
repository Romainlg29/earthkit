---
'@earthkit/clouds': patch
---

The ultra quality's volumetric clouds no longer show rings around the camera when seen from above at a slant: the march's strides through clear air could jump past a thin cloud at the end of the ray, for some step counts and not others. A stride now stops at the ray's last step.
