---
'@earthkit/globe': minor
'@earthkit/clouds': minor
---

Cloud shadows. `@earthkit/globe` adds sun shadows for plugins: `context.registerSunShadow({ name, transmittance })` (and
`earth.sunShadows`) dims the atmosphere light's direct sunlight per pixel on every material it shades, terrain, sea and
models alike. `@earthkit/clouds` uses it to shade the ground under its clouds, offset by the sun's slant and drifting with
the wind, with a coverage map too. The new `shadows` setting (default true) turns it off.
