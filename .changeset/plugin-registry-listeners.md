---
'@earthkit/globe': patch
---

The plugin registries share two internal functions for adding a listener and notifying the listeners instead of seven copies of the same code. Each registry's `listeners` stays a protected `Set`. Behaviour and error messages are unchanged.
