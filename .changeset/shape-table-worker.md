---
'@earthkit/globe': patch
---

New `buildShapeTable` in `@earthkit/globe/vector`: builds a `ShapeTable` from a GeoJSON file's bytes, `Blob` or text in
a worker, so the page neither parses nor builds, with an `AbortSignal`. A worker that cannot load leaves the build to the
page; one that crashes rejects, and the next call starts a new one. `createShapeTableWorker` and the
`@earthkit/globe/shape-table-worker` export are for bundlers that need their own factory.
