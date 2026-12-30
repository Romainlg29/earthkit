---
'@earthkit/globe': patch
---

Unloaded building (and their depth), label and map-style tiles let go of their meshes, which three's renderer kept through their shared materials (the city example grew by 0.9 GB a minute), and the tiles' fade forgets unloaded tiles it kept to finish their fade quickly.
