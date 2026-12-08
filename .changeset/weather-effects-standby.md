---
'@earthkit/postprocessing': minor
'@earthkit/weather': patch
---

Screen effects take a `standby` option: the pass stays registered while the effect has nothing to draw, behind a uniform branch, so turning it on builds no pipeline. The weather's rain and snow, lightning and lens droplets stand by by default, so the first rain or storm no longer hitches.
