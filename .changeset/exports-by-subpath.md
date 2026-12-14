---
"@earthkit/globe": minor
"@earthkit/water": minor
"@earthkit/draw": minor
"@earthkit/boats": minor
"@earthkit/scatter": minor
---

Exports by subpath: `@earthkit/globe` keeps the everyday API and the rest moves to `/nodes`, `/rendering`, `/plugin`, `/atmosphere`, `/tiles`, `/vector` and `/geodesy`; `@earthkit/water/physics` and `/nodes`, `@earthkit/draw/geometry`, `@earthkit/boats/hull` and `@earthkit/scatter/placement` hold the rest of the plugin packages' names, and the root no longer re-exports them
