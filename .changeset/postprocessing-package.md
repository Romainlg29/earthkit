---
'@earthkit/postprocessing': minor
---

New package `@earthkit/postprocessing`: screen effects as plugins. `ScreenEffect` is a small base class (one effect, one render pass, added and removed at runtime, `enabled = false` at no cost) that apps and other packages build their own effects on. `Bloom`, `ColorGrading` and `Vignette` are built on it, each its own plugin, with `<Bloom>`, `<ColorGrading>`, `<Vignette>` and a generic `<Effect effect>` in `@earthkit/postprocessing/react`.
