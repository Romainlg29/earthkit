---
'@earthkit/globe': patch
---

`terrain.sampleElevation` is about 4 times faster with a few hundred tiles on screen (3 to 0.7 µs a read): the tiles are listed once each time they change, and the tile of the last read is tried first. Buildings, labels and the plugins that read the ground follow.
