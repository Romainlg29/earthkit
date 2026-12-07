---
'@earthkit/draw': patch
---

Hovering over a feature no longer copies every ring of its polygon to test the pointer against it, and the gizmo's hit test no longer builds throwaway arrays, so hovering a large polygon is lighter. The select and drawing modes also share small protected helpers for the gizmo size, starting a drag and remembering a tapped height.
