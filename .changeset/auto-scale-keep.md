---
'@earthkit/globe': patch
---

`resolutionScale: 'auto'` keeps a finer scale it tried only while it holds about 55 frames per second over five seconds: it no longer goes back to full resolution at 54 frames per second when the scale below held 60.
