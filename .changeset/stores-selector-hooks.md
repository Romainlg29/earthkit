---
'@earthkit/globe': minor
---

Breaking: `useEarthState` (the 10 Hz polling hook) is removed. `useEarth(selector)` and `useEarthView(selector)` read stores that the Earth writes from its frame loop only when a value changed, with shallow comparison so inline tuple selectors never loop and a component renders only when a picked field changes; `useEarth()` still returns the `Earth`. New: `createStore`, `shallowEqual`, `Store`, `useStore`, `EarthState`, `EarthViewState`, and `earth.store` and `earth.viewStore`.

Migration: replace `useEarthState()` with `useEarth(state => state.loaded)` or `useEarthView(view => view.zoom)`; for tile and memory figures call `earth.inspect()` in a handler or `useEarthFrame`.
