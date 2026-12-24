---
'@earthkit/globe': minor
---

Less garbage while the camera moves: selecting terrain and 3D Tiles tiles, and the raycasts of the ground behind scale bars, navigation controls and hidden pins, allocate a small part of what they did. `Terrain.raycast(raycaster, target)` is new: the nearest hit of a ray on the loaded terrain, without the objects of three's `intersectObject`.

Terrain edited beyond a tile's heights while exaggerated is no longer culled or missed by raycasts too early.
