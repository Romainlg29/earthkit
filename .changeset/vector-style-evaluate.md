---
'@earthkit/globe': patch
---

Vector tiles process faster in the worker: style property lookups no longer build a string per evaluation, tiles drawn with screen-facing symbols skip symbol layers they never use, and line options are evaluated once per feature instead of once per ring.
