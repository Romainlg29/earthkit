---
'@earthkit/globe': minor
---

Light shafts: `<Atmosphere lightShafts>` (`new Atmosphere({ lightShafts: true })`, or `createAerialPerspective(..., { lightShafts })`) lets the sun shadows (`earth.sunShadows`, the clouds of `@earthkit/clouds`) shade the haze as well as the ground: shafts of light converging on the sun under broken clouds, darker haze under an overcast. Off by default: twelve shadow reads per pixel, for desktop GPUs.
