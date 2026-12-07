---
'@earthkit/globe': patch
---

The Web Mercator helpers (longitude wrapping, latitude to map y, tile row to latitude) now live once in an internal module (not exported) and are shared by the main thread and the workers instead of being copied. Results are bit-for-bit the same.
