---
'@earthkit/globe': minor
'@earthkit/boats': patch
'@earthkit/compare': patch
'@earthkit/draw': patch
'@earthkit/geocoder': patch
'@earthkit/measure': patch
'@earthkit/clouds': patch
'@earthkit/postprocessing': patch
'@earthkit/scatter': patch
'@earthkit/water': patch
---

Every React component now makes its vanilla instance once per mount with the new `useInstance(create, dependencies)` hook (exported from `@earthkit/globe/react`, for your own components and plugins too), which disposes it on unmount and keeps one live instance through StrictMode's double mount, so `<Earth>`, `<Atmosphere>`, `<Water>`, `<Marker>`, `<Popup>` and the headless controls no longer leak or dispose early. `<Terrain>` and `<Imagery>` build in the commit that mounts their sources, without an extra render, and changing `<Earth initialView>` after mount now warns in development and says to remount with a `key`.
