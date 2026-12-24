---
'@earthkit/clouds': patch
---

With `quality: 'auto'`, the volumetric clouds no longer vanish for a few seconds on desktops that draw them at 25 frames per second or more: only slower ones still try a round without them.
