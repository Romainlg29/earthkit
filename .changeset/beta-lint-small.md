---
'@earthkit/terrain-style': patch
'@earthkit/geocoder': patch
'@earthkit/weather': patch
'@earthkit/compare': patch
'@earthkit/postprocessing': patch
'@earthkit/controls': patch
'@earthkit/baked-atmosphere': patch
---

Internal refactor for the strict lint rules, no behaviour change.

`@earthkit/weather/effects` exports the `DropRay` type: `Precipitation.dropCoverage` (protected) now takes a `DropRay`.
`@earthkit/compare`: new protected hook `Compare.dragListenersFor` (returns `HandleDragListeners`, now exported).
`@earthkit/geocoder`: new protected hooks `Geocoder.searchOptionsFor` and `GeoJSONProvider.resultId`.
