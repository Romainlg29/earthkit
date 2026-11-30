---
'@earthkit/clouds': minor
---

Volumetric clouds: `quality: 'ultra'` (opt-in, never picked by `'auto'`) draws the clouds within 50 km of the camera
(`CLOUD_VOLUME_RANGE_METERS`) as a 3D volume, the layer's own clouds rounded and carved by 3D Perlin-Worley noise generated
at startup, lit by the sun, the Moon and the sky with multiple scattering. The camera can fly through them; farther away
they cross-fade into the layer.
