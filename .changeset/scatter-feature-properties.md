---
'@earthkit/scatter': minor
---

`density` takes an expression, evaluated per object, and expressions read numbers from the density map with `['get', name]`: `ScatterFeatureMap`'s new `properties` option (and `<ScatterFeatureSource properties>`) names the feature properties to read, such as a forest's canopy height or leaf type. `ScatterFeatureMap.sample` now resolves to `{ weights, properties }`; an app's own `ScatterDensitySampler` may return either that or the weights alone.
