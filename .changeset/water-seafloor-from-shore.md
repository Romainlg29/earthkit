---
'@earthkit/water': minor
---

The seafloor shows through the shallows near every shore with no depth data (`seafloorFromShore`, default true): it slopes down from the nearest shore at the new `seafloorSlope` (default 0.03), which the surf shoals over too. Custom mesh shadings get `ground.seafloorWeight` (how much `ground.depthMeters` is known, 0 to 1): weigh the depth by it, as it no longer reads very deep where unknown.
