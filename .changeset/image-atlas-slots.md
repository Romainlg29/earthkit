---
'@earthkit/globe': patch
---

Fixed a map style's image atlas growing without end when images change size: a slot reused by a smaller image shrank for good.
