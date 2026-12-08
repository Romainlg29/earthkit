---
'@earthkit/globe': patch
---

The sky from the cache or a precomputed file (`@earthkit/baked-atmosphere`) is ready sooner: its textures upload in one frame instead of being paced over several (about 400 ms of waiting on an integrated GPU), and checking a loaded file takes about 6 ms instead of about 60.
