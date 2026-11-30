---
'@earthkit/globe': minor
---

The render pipeline dithers its output while an atmosphere is composited, so dusk and deep blue skies no longer band. Turn it off with `<Atmosphere dithering={false} />` or `EarthRenderPipeline`'s `dithering` option.
