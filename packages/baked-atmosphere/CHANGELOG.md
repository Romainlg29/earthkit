# @earthkit/baked-atmosphere

## 0.1.0-alpha.8

## 0.1.0-alpha.7

### Minor Changes

- b4318fb: New package, `@earthkit/baked-atmosphere`: the default atmosphere's lookup textures baked into one 3 MB file. Use it with `<Atmosphere precomputedTextures={bakedAtmosphereTexturesUrl}>` and a first visit shows the real sky without generating them. It's a separate package so `@earthkit/globe` stays small.

### Patch Changes

- 8e0d1bb: Low visibility no longer whites out the sky and the ground: the approximated multiple-scattering table integrates each step's scattering from its transmittance instead of sampling it, which overshot by tens of kilometres per step in thick haze (`fromVisibility` under about 20 km). The lookup textures generate again (`ATMOSPHERE_PRECOMPUTE_VERSION` 3) and the baked ones are re-baked.
