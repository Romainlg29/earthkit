---
'@earthkit/globe': patch
---

Fixed black dots seen from inside a cloud: the haze up to a point within half a metre of the camera (`createAerialPerspectiveAlongRay`, `getAerialPerspective`) was not a number.
