---
'@earthkit/globe': minor
---

The sun's disk is drawn with limb darkening (darker and redder towards its edge, Hestroffer and Magnan's fit at each channel's wavelength, with the disk's total light unchanged), and atmospheric refraction lifts the sun, the Moon and the stars near the horizon (Bennett's formula, about 0.57° at the horizon, an approximation for observers near the ground), so the setting sun flattens and sets a few minutes later. New: `getRefractionRadians` and `removeRefraction`.
