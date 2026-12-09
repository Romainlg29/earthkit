---
'@earthkit/globe': patch
---

A style change no longer copies every GeoJSON source's features on the main thread: the earth reads the style's root on each change through `getStyle()`, which deep-copied the whole document, so with a 100,000-feature source each `addLayer`, `removeLayer` or `setPaintProperty` cost a 100 to 180 ms task. `getStyle()` and `getSource()` now keep a GeoJSON source's `data` object by reference (as `setGeoJsonSourceData` does: treat it as immutable) and copy the rest.
