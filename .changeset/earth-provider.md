---
'@earthkit/globe': minor
'@earthkit/baked-atmosphere': patch
'@earthkit/boats': patch
'@earthkit/clouds': patch
'@earthkit/compare': patch
'@earthkit/controls': patch
'@earthkit/draw': patch
'@earthkit/geocoder': patch
'@earthkit/measure': patch
'@earthkit/postprocessing': patch
'@earthkit/scatter': patch
'@earthkit/terrain-style': patch
'@earthkit/water': patch
'@earthkit/weather': patch
---

`<EarthProvider>` sits outside `<Canvas>`, owns the vanilla `Earth` and takes its settings (`initialView`, `view`, `viewTransitionSeconds`, `date`, `cameraLimits`, `plugins`, `defaultOverlayStyles`), so a panel next to the canvas reads the same map as the components inside it (`useEarth`, `useEarthView`, `useEarthEvent`). `<Earth>` now only connects that instance to the canvas's renderer and frame loop (`renderPipeline` stays on it) and throws `<Earth> must sit inside <EarthProvider>` without one: wrap every `<Canvas>` in `<EarthProvider>` and move the props above onto it. Each provider is its own map, so several fit on one page.
