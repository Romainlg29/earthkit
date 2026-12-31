---
'@earthkit/formats': minor
---

CSV and TSV: `@earthkit/formats/csv` reads points from longitude and latitude columns, or any geometry from a WKT column, with `readCsv`, and exports with `writeCsv`. `@earthkit/formats/csv-table` reads the same files with `readCsvTable` as a `ShapeTable`, built in a worker.
