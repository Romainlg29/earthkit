---
'@earthkit/globe': minor
---

Models and buildings cast shadows from the sun: `<AtmosphereObjectShadows>` inside `<Atmosphere>` (`atmosphere.objectShadows.set()` in vanilla) makes the map style's 3D buildings and every mesh with `castShadow` shade the terrain, the sea and each other. `distanceMeters`, `mapSize` and `cascades` change live. Off by default. A shadow map is drawn again only when the view, a caster or the sun moved.
