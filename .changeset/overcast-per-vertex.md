---
'@earthkit/globe': patch
'@earthkit/weather': patch
---

The light of an overcast over the camera, and the light on the rain and snow, are looked up once per vertex of the full-screen pass instead of at every pixel (`AtmosphereCameraNodes.overcastRadiance`), and the haze's shader is about a quarter shorter.
