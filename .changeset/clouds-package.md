---
'@earthkit/clouds': minor
---

New package `@earthkit/clouds`: a global cloud layer as a plugin (`new Clouds()`, `<Clouds>` from `@earthkit/clouds/react`), procedural by default with no input. A thin shell at `altitudeMeters`, drawn in the render pipeline's `radiance` stage, with coverage from seeded fractal noise (a weather noise and a cloud noise) that drifts with `windMetersPerSecond`. Under `<Atmosphere>` the clouds are lit by its sun and sky at their height, white on top and grey beneath when thick, with a silver lining, and hazed by the air. Settings: `coverage`, `altitudeMeters`, `densityScale`, `windMetersPerSecond`, `weatherSizeMeters`, `cloudSizeMeters`, `seed`; `quality` `'high'`, `'low'` or `'auto'`.
