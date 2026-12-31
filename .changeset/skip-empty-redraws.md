---
'@earthkit/globe': patch
---

Changing a map style source (`setData`, a paint property, `invalidate`) no longer redraws the map regions where that source draws nothing before and after the change.
