---
'@earthkit/globe': minor
---

The atmosphere's multiple scattering now defaults to Hillaire's table (`AtmosphereParameters.multipleScattering: 'approximated'`), as Unreal's sky does: a first generation of the lookup textures takes 2 to 3 s on a desktop GPU instead of 8 to 9 s. The sky's luminance is within about a percent of before by day and at sunset, and about a fifth brighter in deep twilight. `AtmosphereParameters.create({ multipleScattering: 'iterated' })` keeps Bruneton's orders, and its textures cached before still load. The playground's `?approximated` switch became `?iterated`.
