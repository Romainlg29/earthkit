---
'@earthkit/globe': patch
---

Vector maps with many features draw sooner and hold less memory. Tiles no longer tessellate fills and lines that lie
outside them, neighbour tiles are only loaded for draped labels and layers that reach past their tile, and the regions
on screen are redrawn before hidden ones. The picture is unchanged. A pattern image used only by features outside a tile
is no longer reported missing by that tile.
