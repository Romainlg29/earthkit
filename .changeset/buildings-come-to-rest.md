---
'@earthkit/globe': patch
---

A map with 3D buildings comes to rest: where some buildings had no terrain under them, the ground was read again every half second and frames kept being drawn for good. It is now read again only when the drawn terrain has changed.
