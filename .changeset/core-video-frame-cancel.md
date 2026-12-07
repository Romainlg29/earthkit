---
'@earthkit/globe': patch
---

Fix `VideoSource` cancelling an unrelated animation frame callback when its layer is removed: it now cancels only the kind of callback it scheduled.
