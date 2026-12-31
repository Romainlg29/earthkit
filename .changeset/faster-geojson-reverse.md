---
'@earthkit/geocoder': patch
---

`GeoJSONProvider.reverse` no longer measures the distance to every point of lines that are too far: about twenty times faster over tens of thousands of lines. A line crossing the meridian opposite the position is no longer taken for one beside it.
