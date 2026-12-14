---
'@earthkit/globe': minor
'@earthkit/controls': patch
---

`<EarthControls>` takes its features as parts (`EarthControlsKeyboard`, `EarthControlsBoxZoom`, `EarthControlsDoubleClickZoom`, `EarthControlsCooperativeGestures`, `EarthControlsDefaults`), each on while mounted, and `useEarthControls(selector)` reads what is on from anywhere under `<EarthProvider>`; **breaking:** the `keyboard`, `doubleClickZoom`, `boxZoom` and `cooperativeGestures` props are gone. New headless `Navigation*` parts (`NavigationZoomIn`, `NavigationZoomOut`, `NavigationCompass`, `NavigationGroup`, `NavigationScale`, `NavigationView`, `NavigationFullscreen`, `NavigationGeolocate`) ship no CSS.
