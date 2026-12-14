---
'@earthkit/globe': minor
'@earthkit/postprocessing': minor
'@earthkit/weather': minor
---

One render pipeline: `<RenderPipeline antialiasing dithering>` inside `<Earth>` hosts it, an `<Atmosphere>` inside it is composited and screen effects (`<Bloom>`, `<Precipitation>`, `<Effect>`) inside it register their passes; they throw outside one, stating the fix. `<Atmosphere antialiasing dithering renderPipeline>`, `<Earth renderPipeline>`, `EarthRenderPipelineHost` and `useClaimRenderPipeline` are gone: put `<RenderPipeline>` around the atmosphere and effects, and leave it out to build the pipeline output yourself (an `<Atmosphere>` outside one is not composited). Screen effects get one `active` state in place of `enabled` and `standby` (`effect.active = false` removes the pass; the weather's effects still stand by while there is nothing to draw), and `inspect()` reports `{ active, registered, drawing }`.
