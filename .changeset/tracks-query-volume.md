---
'@earthkit/tracks': minor
---

`Tracks.queryVolume` lists the objects in a volume at the clock's time: a longitude-latitude box or a GeoJSON polygon between two heights, or a sphere. `Tracks.queryVolumes` does it for many volumes in one call, such as which sector each aircraft is in: with thousands of objects, a hundred take little longer than one.
