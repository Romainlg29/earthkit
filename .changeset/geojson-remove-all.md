---
'@earthkit/globe': patch
---

Fix `removeAll` in a GeoJSON source update throwing a RangeError for a very large number of features (about 150,000 and more).
