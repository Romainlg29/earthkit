---
'@earthkit/globe': minor
'@earthkit/terrain-style': minor
'@earthkit/draw': minor
'@earthkit/compare': minor
'@earthkit/geocoder': minor
---

Callbacks are read through React 19.2's `useEffectEvent`, so the `react` peer range starts at 19.2 and an inline arrow function reloads nothing: `createWorker`, `transformRequest` and `onStyleImageMissing` on the sources, `<Terrain material>`, and the event handlers of the hooks and components. `createMaterial` is renamed `material` (`Terrain` option and prop, `TerrainStyle.material`); a new `material` function applies to tiles loaded afterwards, so remount `<Terrain key>` to restyle.
