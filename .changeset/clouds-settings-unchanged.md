---
'@earthkit/clouds': patch
---

`Clouds.setSettings` does nothing when the settings resolve to what the clouds already have, so a weather change that leaves them as they were no longer restarts their settling or asks for a frame. The clouds also let go of their reflection camera when removed, and no longer allocate each frame to update the overcast.
