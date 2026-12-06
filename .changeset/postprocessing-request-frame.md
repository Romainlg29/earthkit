---
'@earthkit/postprocessing': patch
---

Changing the settings of `Bloom`, `ColorGrading` and `Vignette` now asks for a frame, so the change shows on an on-demand render loop. `<Effect enabled={false}>` no longer adds its pass and removes it again on mount.
