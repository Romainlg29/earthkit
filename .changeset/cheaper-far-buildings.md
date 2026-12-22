---
'@earthkit/globe': patch
---

3D buildings cost less over a city: tiles of buildings out of view are not drawn, fewer building and label tiles are loaded beside and behind the camera, and a shadow map is drawn again only once something in it moved enough to show.

A tile of 3D buildings or labels whose download fails is asked for again three times instead of leaving a hole until the camera moves away, and what it replaces stays drawn meanwhile.
