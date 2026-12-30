---
'@earthkit/globe': patch
---

Splitting a terrain tile for its imagery's detail takes 5 to 11 times less main thread, with the same children: only the triangles a split crosses are cut, each vertex's place against the splits is worked out once for the four children, and a material clone per child is no longer made and thrown away. A tile whose split fails is left as it was and drawn whole, without leaking the children's materials.
