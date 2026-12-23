---
'@earthkit/globe': patch
---

Turning or panning the camera drops fewer frames while terrain loads: no more tiles start parsing in a frame once a few milliseconds have passed, where up to five could.
