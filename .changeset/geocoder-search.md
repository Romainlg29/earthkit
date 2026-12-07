---
'@earthkit/geocoder': patch
---

Searching and reversing in a GeoJSON index is faster: a one-word query no longer splits every candidate text, and distance and containment tests allocate less.
