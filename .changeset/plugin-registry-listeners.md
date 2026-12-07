---
'@earthkit/globe': patch
---

The plugin registries share one internal listener set instead of seven copies of the same code. Behaviour and error messages are unchanged.
