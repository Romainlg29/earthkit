---
'@earthkit/globe': minor
'@earthkit/draw': minor
'@earthkit/measure': minor
'@earthkit/boats': patch
'@earthkit/compare': patch
'@earthkit/geocoder': patch
'@earthkit/clouds': patch
'@earthkit/postprocessing': patch
'@earthkit/scatter': patch
'@earthkit/water': patch
---

Breaking: plugins install through providers. `<EarthProvider plugins>` and `usePlugin` are removed; `createPluginStore` (with `StatefulPlugin`) makes a plugin's provider and selector hook, and `useInstallPlugin` is what a plugin package's own components use. `@earthkit/draw` gets `DrawProvider` and `useDraw(selector)` (state, actions and `instance` in one store, like `useEarth`) and `@earthkit/measure` gets `MeasureProvider` and `useMeasure(selector)`; `useDrawState`, `useMeasureState` are removed, and `useDrawEvent` and `useElevationProfile` read the provider instead of taking an instance.

Migration: replace `<EarthProvider plugins={[draw]}>` and `useDrawState(draw)` with `<DrawProvider>` inside `<EarthProvider>` and `useDraw(state => state)` (`const [mode, setMode] = useDraw(s => [s.mode, s.setMode])`); `useDraw()` is the `Draw`. Likewise for `Measure`. For any other plugin, `createPluginStore({ name, create })`.
