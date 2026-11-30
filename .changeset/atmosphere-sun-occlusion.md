---
'@earthkit/globe': minor
---

Overcast lighting: `atmosphere.sunOcclusion` (and `<Atmosphere sunOcclusion>`), 0 clear to 1 an unbroken overcast. The covered share of the sky shows a deck's grey underside, the haze, the sky reflections and the skylight on surfaces (GPU and `getSunAndSkyIlluminance` on the CPU) drop to the deck's diffuse light, and the sun's disc, the Moon, the stars and the moonlight fade, so storms no longer look sunlit. The sun's direct light on surfaces stays with the sun shadows. New: `OVERCAST_DIFFUSE_TRANSMITTANCE`, `getOvercastSkyIlluminance`, `AtmosphereContext.getOvercastRadiance`.
