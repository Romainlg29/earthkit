# Multiple scattering: approximated or iterated

Detail for the `atmosphere-and-sun` skill.

The lookup textures precompute the light scattered more than once with Hillaire's (2020) multiple-scattering table by
default (`multipleScattering: 'approximated'`), as Unreal's sky does: a first generation takes 2 to 3 s on a desktop GPU.
`AtmosphereParameters.create({ multipleScattering: 'iterated' })` precomputes Bruneton's orders one by one instead, the
reference sky, at three to six times the first generation's time (8 to 9 s on the same GPU; the IndexedDB cache makes
later loads fast either way). The approximated sky's luminance is +0.5% at noon and +0.7% at sunset on average (1.6% and
3.2% at the 95th percentile); in deep twilight (sun 5° below the horizon), the dim sky comes out about a fifth brighter. The skylight on the ground is a little
bluer (blue +5 to 7% by day), which tints distant haze by a few levels.
Use `'iterated'` when that twilight matters more than the first start.

With `'iterated'`, sampling fewer directions for the third and higher scattering orders speeds it up:
`higherOrderScatteringDensityAngularSamples: 6` is about 13% faster with the sky's light 0.4% off on average; 4 is about
18% faster and 1.1% off. Left unset it samples as many directions as `scatteringDensityAngularSamples`.

```ts
import { Atmosphere } from '@earthkit/globe'
import { AtmosphereParameters } from '@earthkit/globe/atmosphere'

const atmosphere = new Atmosphere({ parameters: AtmosphereParameters.create({ multipleScattering: 'iterated' }) })
```
