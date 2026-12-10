---
'@earthkit/globe': patch
---

Internal refactor for the strict lint rules, no behaviour change

`MapStyleOverlay.drawRegion` (protected, for subclasses) takes the region's range, level, tiles and buckets as one `RegionContents` object (exported from `@earthkit/globe/vector`) instead of four parameters.
