---
'@earthkit/globe': patch
---

Labels facing the viewer build about three to four times faster in the worker: their glyph and icon vertices and indices are written straight into typed arrays instead of plain arrays copied at the end.
