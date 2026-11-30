---
'@earthkit/scatter': minor
---

Scatter on any surface: the `surface` option (`<Scatter surface={object}>`, `scatter.setSurface`) places objects on the visible meshes of an `Object3D` (a model, photogrammetry, a 3D Tiles renderer's group) instead of the terrain. Each mesh places its own objects on the highest of its triangles at each point (roofs and the ground between, never walls), with slopes from its normals or faces and elevation above the ellipsoid; a mesh that moves is placed again, and scaled meshes keep objects' sizes in metres.
