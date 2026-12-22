---
'@earthkit/globe': patch
'@earthkit/water': patch
---

New terrain tiles show faster: their flat-map attributes take less than half the time to compute, and tiles sharing a terrain shading (a sea) share its program lookup (0.4 ms down to 0.02 ms per tile). A terrain tile draws with 4 vertex buffers instead of 6.
