---
'@earthkit/globe': patch
---

Fix `Imagery` leaking its overlays (a map style's worker) when it is constructed with an invalid `screenClip`: the clip is now checked before any overlay is created.
