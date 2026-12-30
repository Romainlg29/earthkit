---
'@earthkit/globe': patch
---

`resolutionScale: 'auto'` keeps a finer scale only while it holds about 55 frames per second, and steps back down when it later falls under that: it no longer settles at full resolution at 54 frames per second when the next scale down held 60.
