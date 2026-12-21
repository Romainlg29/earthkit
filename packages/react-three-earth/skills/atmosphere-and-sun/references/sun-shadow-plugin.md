# A plugin that shades the sun

Detail for the `atmosphere-and-sun` skill.

```ts
import { PLUGIN_API_VERSION, type EarthPlugin } from '@earthkit/globe/plugin'
import { Vector3 } from 'three'
import { float, smoothstep, uniform } from 'three/tsl'
import type { Node } from 'three/webgpu'

// A smoke plume's shadow: 30 % of the sun within 20 km of a point (ECEF, kilometres), all of it beyond 40 km.
const centreKilometers = uniform(new Vector3(4000, 0, 4900))
export const smokeShadow: EarthPlugin = {
  name: 'smoke-shadow',
  apiVersion: PLUGIN_API_VERSION,
  install(context) {
    context.registerSunShadow({
      name: 'smoke-shadow',
      transmittance: ({ positionKilometers }) => smoothstep(20, 40, positionKilometers.distance(centreKilometers)).max(float(0.3)) as unknown as Node<'float'>,
      // The plume stays put: the map is drawn once, not every frame.
      revision: 0,
    })
  },
}
```

`transmittance` gets a point's ECEF position in kilometres (under every caster: the map evaluates one ray towards the
sun per texel), the light's direction and the map's texel size (`pixelSizeKilometers`, to skip finer detail). Animate it
through uniforms, and raise a counter that `revision: () => counter` returns when they moved enough to see: the map is then drawn
only when the shadow, the sun or the camera's surroundings changed (without `revision`, every frame). Registering or removing a shadow recompiles only the map's own pass, in the background (the last shadows stay shown meanwhile). With `topAltitudeMeters` (the casters' top, a number or a function) points above are sunlit. The sky's diffuse light is not dimmed. Read the map in your own material with `atmosphere.context.sunShadowMap.transmittance(positionKilometers, altitudeKilometers)`.
