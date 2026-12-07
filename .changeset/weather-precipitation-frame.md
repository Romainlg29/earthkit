---
'@earthkit/weather': patch
---

The precipitation effect no longer allocates a wind tuple every frame, and the weather's drivers share one helper to apply their settings.
