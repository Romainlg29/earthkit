---
'@earthkit/globe': patch
---

`updateData` on a `GeoJsonSource` that holds a `ShapeTable` no longer turns it back into GeoJSON: the table is kept
and the changes are held beside it, so an edit no longer copies the whole data into objects on either thread.
