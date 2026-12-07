---
'@earthkit/globe': patch
---

The React `<Marker>`, `<Popup>`, `<Earth>` and `<EarthControls>` share small internal hooks for the class name, the parent element and the pointer element instead of repeating them. Behaviour is unchanged.
