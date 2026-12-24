---
'@earthkit/tracks': patch
'@earthkit/data-layers': patch
---

`Tracks.remove` and `setColor` take the same time however many objects there are. The `Graticule` draws every second, fourth… line in regions far towards the horizon, where thousands of them ran together into one tint.
