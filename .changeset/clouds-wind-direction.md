---
'@earthkit/clouds': minor
'@earthkit/weather': minor
---

Clouds drift in any direction. `windDirectionDegrees` on `<Clouds>` is where the wind blows from (270, from the west, by default), and a weather's clouds follow its whole wind rather than its eastward part. They now move at the wind's speed around the camera, where they were slower away from the equator, and cirrus' fibres lie along the wind.
