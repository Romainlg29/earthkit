---
'@earthkit/globe': minor
---

A shader pipeline nothing draws with any more is kept for a minute (64 at most) instead of thrown away at once: objects that go and come back (a scatter placed again after a setting changes, terrain tiles reloaded, a layer switched off and on) draw at once with it instead of compiling it again in the frame they return. `Earth.update` releases those left unused; `earth.inspect().shadersKept` counts them. Wraps three r187's private `Pipelines._releasePipeline` and `_releaseProgram`.
