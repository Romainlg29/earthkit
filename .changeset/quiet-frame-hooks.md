---
'@earthkit/globe': patch
---

Less garbage on every frame: `useEarthFrame`, `<Earth>` and `<EarthControls>` no longer copy React Three Fiber's canvas state (about 7 KB for each hook, each frame), and labels and 3D buildings choose their tiles without making new lists while the camera sees the same ones. `useEarthFrame` must sit inside the canvas, as documented: outside it, it now throws instead of joining whichever canvas came first.
