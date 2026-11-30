---
'@earthkit/clouds': minor
---

The clouds set the atmosphere's overcast while installed: `sunOcclusion` from their cover over the camera (the coverage
map's there once loaded, else `coverage`, less what thin clouds let through; new `cloudSunOcclusion`) and
`overcastTopMeters` to their top, both put back as they were on uninstall or with the new `overcast: false` setting. Their own light ignores the overcast. `CloudCoverageMap`
gains `coverageAt(latitudeDegrees, longitudeDegrees)`.
