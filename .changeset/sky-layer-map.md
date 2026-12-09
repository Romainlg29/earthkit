---
'@earthkit/globe': minor
'@earthkit/clouds': patch
---

Sky layers (`registerSkyLayer`, the clouds' reflections in the sea) are drawn into a cached texture of every direction
from the ground under the camera, `atmosphere.context.skyLayerMap`, which the sky's reflections read. Installing or
removing the clouds no longer recompiles every lit shader: only the map's pass compiles, in the background. A glossy
pixel reads one texel instead of a cloud lookup; new `altitudeMeters` on a sky layer lets reflections meet it where it
stands (the clouds give their layer's height). The sun shadow map's far cascade now reaches the camera's horizon, the
whole globe from orbit, as before the map. Both passes are drawn with the scene's camera. Removed:
`AtmosphereLight.skyLayers`.
