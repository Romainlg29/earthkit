---
'@earthkit/clouds': patch
---

Faster volumetric clouds up close (`'ultra'`): the march strides three steps at a time through clear air and steps back into a cloud it lands in, short rays (up or down through the layer) take fewer steps (about one per 80 m, at least 24), and the light march towards the sun takes 2 steps instead of 5 past 12 km from the camera.
