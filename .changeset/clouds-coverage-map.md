---
'@earthkit/clouds': minor
---

Clouds take real cloud cover from the app's data: `<CloudCoverageSource>` inside `<Clouds>`, or `clouds.setCoverageMap(new CloudCoverageMap(...))`, with one global plate carrée image (`url`) or tiles at one zoom level stitched once (`tiles: { url, zoom, projection: 'EPSG:3857' | 'EPSG:4326' }`). `channel`, `clearValue` and `overcastValue` turn pixels into cover. The map replaces the procedural weather; the clouds' noise still shapes single clouds in it and the wind drifts it. Until it loads, or if it fails, the weather stays procedural. `clouds.inspect().coverageMap` reports its state.
