---
'@earthkit/weather': minor
---

`Lightning` draws cloud-to-ground bolts: `boltShare` of the flashes (0.4 by default) strike 2.5 km to `farthestBoltMeters` (12 km) away as a branching channel from the clouds' base (`cloudBaseMeters`). The weather sets the base to its clouds' altitude and the farthest within its visibility. `buildLightningChannel` builds a seeded channel on its own.
