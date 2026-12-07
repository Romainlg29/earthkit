---
'@earthkit/globe': patch
---

Vector tiles lay out their labels and lines with less work in the worker: labels along lines find each glyph's place by binary search, and the text, symbol and line meshes are filled without temporary arrays. The output is unchanged.
