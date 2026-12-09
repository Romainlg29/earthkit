---
'@earthkit/globe': patch
---

`atmosphere.reload()` and a new haze (`setParameters`, `<Atmosphere parameters>`, `@earthkit/weather`) keep the sky on screen
while the new lookup textures load into a second set aside, then copy them in and switch the haze's uniforms in the same
frame: no stand-in sky, no unhazed frame in between. `reload({ keepSky: false })` refills the textures in place as before.
