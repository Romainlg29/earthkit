---
'@earthkit/globe': patch
---

Custom vector layer geometry reuses the shared position padding, and GeoJSON tiles build each feature object once instead of once per style layer.
