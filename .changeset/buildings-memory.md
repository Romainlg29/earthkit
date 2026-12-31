---
'@earthkit/globe': patch
---

3D buildings take far less memory on the page: their vertices are let go once the GPU holds them, instead of staying in both places.
