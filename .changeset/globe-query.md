---
'@earthkit/globe': minor
---

`@earthkit/globe/query` searches positions the app holds in typed arrays, up to millions, without an allocation per position. `queryVolume` finds those in a longitude-latitude box or a GeoJSON polygon between two heights (an airspace, with holes, across the antimeridian or around a pole), or in a sphere. `PositionGrid` is an optional index for many volumes at once, and `VolumeTest` tests one position at a time.
