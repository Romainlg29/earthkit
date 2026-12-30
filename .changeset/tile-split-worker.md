---
'@earthkit/globe': patch
---

Terrain tiles are split for their imagery's detail in a worker once the first view has loaded, with the same children as before to the last bit: 3 to 12 times less main thread and 8 to 40 times less garbage per split. The tile is drawn whole until its children arrive, as it was while it waited its turn. Where workers are not available, tiles are split on the main thread as before; a worker that fails to load is reported once with the fix, and its tiles are split on the main thread.
