---
'@earthkit/globe': patch
---

A terrain shading registered or removed once the tiles are on screen (adding `<Water>`, a terrain style, a plugin) no longer freezes the page while every tile recompiles: the new shader compiles in the background on an invisible stand-in, and the tiles keep their shader until it is ready, then take it over.
