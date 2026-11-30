---
'@earthkit/globe': minor
---

Faster first load, opt-in: `AtmosphereParameters.multipleScattering: 'approximated'` precomputes the light scattered more than once with Hillaire's (2020) multiple-scattering table, folded into the single-scattering pass, instead of Bruneton's iterated orders. The first generation takes about a sixth of the time (21 s to 3.6 s on SwiftShader), with the sky within about 1% by day and 3% at sunset (about a fifth brighter in deep twilight). The default, `'iterated'`, generates exactly the same textures as before; the iterated orders' scattering-density texture is now only allocated when they run.
