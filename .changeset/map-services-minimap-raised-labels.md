---
'@earthkit/globe': minor
---

`WmsSource` and `WmtsSource` (and their components) drape map services. `MinimapControl` and `<NavigationMinimap>` show an overview map with what the
camera shows outlined, from `earth.camera.getFootprint()`. Map styles read `symbol-height-offset` and `symbol-height-anchor`, which raise labels
above the ground or to an altitude.

For plugins: `GeographicLines` and `GeographicInstances` draw many lines and models from degrees and metres, on the globe and the flat map, and
`usePluginSettings` hands a component's props to a plugin by value.

Objects between the camera and space no longer turn dark with haze when the view ray misses the atmosphere.
