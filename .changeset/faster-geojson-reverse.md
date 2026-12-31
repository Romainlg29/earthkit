---
'@earthkit/geocoder': patch
---

`GeoJSONProvider.reverse` no longer measures the distance to every point of lines that are too far: about twenty times faster over tens of thousands of lines.
