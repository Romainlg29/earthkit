---
'@earthkit/globe': patch
---

Buildings tessellate about three times faster: their vertices and indices are written straight into typed arrays instead of plain arrays copied at the end.
