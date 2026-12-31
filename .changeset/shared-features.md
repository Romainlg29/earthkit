---
'@earthkit/globe': patch
---

Vector tiles with several style layers on one source layer (roads, labels) build faster: each feature is decoded once per tile instead of once per style layer.
