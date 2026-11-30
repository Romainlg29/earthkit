---
'@earthkit/clouds': patch
---

Faster clouds up close: the steps through the layer's thickness search with the clouds' 3 coarse octaves and read the fine
octaves once where they stop, instead of every octave at every step (at most about 115 noise reads per pixel near the layer,
down from about 140).
