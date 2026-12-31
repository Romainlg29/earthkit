---
'@earthkit/formats': minor
---

KML and KMZ: `@earthkit/formats/kml` reads placemarks with their folders, data, colours and tracks with `readKml`, and exports with `writeKml`, compressed as KMZ on request. `@earthkit/formats/kml-table` reads the same files with `readKmlTable` as a `ShapeTable`, built in a worker. Descriptions come as plain text and network links are never followed.
