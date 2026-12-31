---
'@earthkit/scatter': patch
---

Scattered objects take several times less memory on the page with GPU culling, and about a quarter less on the GPU: the page keeps one packed copy of each object, what the culling writes is on the GPU alone, and impostors read their axes from 16 bytes instead of 48.
