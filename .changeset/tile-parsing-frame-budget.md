---
'@earthkit/globe': patch
---

Turning or panning the camera drops fewer frames while terrain loads: tiles are parsed, and split for their imagery's detail, a few milliseconds a frame, where several could hold one.
