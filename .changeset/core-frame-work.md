---
'@earthkit/globe': patch
---

Each frame of `Earth.update` does less work: the camera's view is read once, `project` and markers reuse their scratch objects, and the terrain's symbol and building updates loop in place instead of through generators.
