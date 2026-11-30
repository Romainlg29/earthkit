---
'@earthkit/globe': minor
---

Height fog: `<Atmosphere heightFog={{ visibilityMeters, altitudeMeters, scaleHeightMeters }}>` (and `new Atmosphere({ heightFog })`, `atmosphere.heightFog.set(...)`) adds exponential fog that pools in valleys and over the sea, lit by the atmosphere's sun, sky and moonlight: white by day, orange at sunset, dark under the Moon, glowing towards the sun. Off by default, changeable at run time without recompiling. New: `HeightFog`, `HeightFogOptions`, `FOG_PHASE_ASYMMETRY`.
