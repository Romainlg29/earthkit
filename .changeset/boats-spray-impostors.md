---
'@earthkit/boats': minor
---

Softer spray: each clump is now a sphere impostor (a camera-facing square shaded as a sphere, soft at the edge and
broken into drops) that glows with the sunlight its drops scatter forward against the sun, instead of a small
polyhedron. `boat.spray.mesh` is now a `Mesh` drawn `count` times rather than an `InstancedMesh`.
