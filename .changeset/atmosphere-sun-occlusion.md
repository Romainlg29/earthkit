---
'@earthkit/globe': minor
---

Overcast lighting: `atmosphere.sunOcclusion` (and `<Atmosphere sunOcclusion>`), 0 clear to 1 an unbroken overcast. The covered share of the sky shows the deck's underside, the haze and the sky reflections take the deck's light, the skylight on surfaces (GPU and `getSunAndSkyIlluminance` on the CPU) drops to the deck's diffuse light, and the sun's disc, the Moon, the stars and the moonlight fade, so storms no longer look sunlit. The sun's direct light on surfaces stays with the sun shadows. A camera above `atmosphere.overcastTopMeters` (default 8000) sees the sky clear. New: `OVERCAST_DIFFUSE_TRANSMITTANCE`, `DEFAULT_OVERCAST_TOP_METERS`, `getOvercastSkyIlluminance`, `AtmosphereContext.getOvercastRadiance` and `getSeenOcclusion`, and a `{ overcast: false }` option on `getSunAndSkyIlluminanceNode` for effects above the clouds.
