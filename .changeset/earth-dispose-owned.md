---
'@earthkit/globe': patch
---

`Terrain.dispose` can be called again safely: unmounting `<Earth>` no longer disposes its terrain's tiles twice (once by the earth, once by `<Terrain>`).
