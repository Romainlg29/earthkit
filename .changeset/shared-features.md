---
'@earthkit/globe': patch
---

Vector tiles with several style layers on one source layer (roads, labels) build faster: a feature is decoded once for all the lines, fills and labels drawn from it instead of once per style layer.
