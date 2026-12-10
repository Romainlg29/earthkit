---
'@earthkit/globe': minor
'@earthkit/geocoder': minor
'@earthkit/boats': patch
'@earthkit/draw': patch
'@earthkit/scatter': patch
---

`<AnchorHtml position>` places your own HTML at a place, `<Anchor position>` holds three.js children, and `useAnchorDrag` drags either; the library draws no markup and injects no CSS. Positions are `[longitudeDegrees, latitudeDegrees, heightMeters]` tuples, also in core: the core `GeographicAnchor` is now `Anchor` (`earth.createAnchor(position)`, `anchor.setPosition(position)`) and `AnchorHtml` is its DOM twin. `Marker`, `Popup`, `useMarker`, `defaultOverlayStyles` and the `earthkit-*` CSS classes and variables are gone: render a popup as an `<AnchorHtml>` while something is selected. `Geocoder` no longer takes `marker` or `markerContainer`: draw the selection from its state.
