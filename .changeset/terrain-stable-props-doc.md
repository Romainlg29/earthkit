---
'@earthkit/globe': patch
---

Documents that `<Terrain>` rebuilds and reloads its tiles when `createMaterial` (or `fade` and its other construction props) changes, so `createMaterial` should be stable; no behaviour changes.
