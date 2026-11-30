---
'@earthkit/clouds': minor
---

Faster clouds at `'high'` and `'ultra'`: they are drawn at half the screen's width and height and rebuilt at full
resolution from the frames before (temporal upscaling, as in Horizon Zero Dawn's clouds), about three times cheaper at
`'high'` near the layer. `CloudQualityLevel` gains `resolutionScale`; `'low'` keeps drawing every pixel.
