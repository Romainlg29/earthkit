---
'@earthkit/globe': patch
---

Map style labels no longer blink when the tiles they come from change places (panning slowly, zooming): the older tile keeps showing its names until the new one has its labels' heights, and both change places in one placement.
