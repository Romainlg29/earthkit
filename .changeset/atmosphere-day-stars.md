---
'@earthkit/globe': patch
---

The sky no longer computes the stars where they cannot show: by day, in a bright sky, and with `starIntensity` 0, each sky pixel now skips the stars' hashes and lookups. The night sky looks the same.
