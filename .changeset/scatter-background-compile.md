---
'@earthkit/scatter': minor
---

A scatter's objects compile their shader in the background the first time they draw, instead of stalling the frame: a scatter added at run time (a layer switched on) shows its objects once their shader is ready, as its tiles appear. Once drawn, a change of shader compiles at once, so objects on screen never disappear.
