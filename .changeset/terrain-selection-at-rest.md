---
'@earthkit/globe': patch
---

An animated scene with a still camera (sea, clouds, rain) no longer selects the terrain's tiles every frame, and the image's render pipeline frees the full-screen textures three made for frames drawn before it was attached (about 9 MB at 480 × 300, more on a large screen).
