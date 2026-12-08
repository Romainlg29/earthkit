---
'@earthkit/globe': minor
---

`useEarthLoaded()` tells React components when the first view has finished loading (terrain and imagery, the atmosphere, the plugins' own loading, the shaders compiling in the background): false, then true. `useEarthLoaded({ suspend: true })` suspends the component until then, for a `<Suspense>` placed inside `<Earth>`. In vanilla, `earth.whenLoaded()` resolves on the `load` event, at once after it, with the same promise every call.
