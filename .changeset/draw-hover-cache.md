---
'@earthkit/draw': patch
---

Hovering a selected feature in the select mode does less work: one hit test input per pointer event and view, and each feature version's vertex and midpoint handles computed once instead of every frame.
