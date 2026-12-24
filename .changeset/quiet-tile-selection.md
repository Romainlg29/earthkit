---
'@earthkit/globe': minor
---

Less garbage while the camera moves: selecting terrain and 3D Tiles tiles, and the raycasts of the ground behind scale bars, navigation controls and hidden pins, no longer allocate for each tile and triangle. `Terrain.raycast(raycaster, target)` is new: the nearest hit of a ray on the loaded terrain, without the objects of three's `intersectObject`.
