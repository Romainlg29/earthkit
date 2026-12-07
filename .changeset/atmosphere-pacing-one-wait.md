---
'@earthkit/globe': patch
---

The atmosphere's lookup textures generate several times faster: each frame's batch is submitted right after the app's frame and waited for once, instead of waiting for the GPU to finish the app's frame first, a round trip that made each batch take two or three frames (about 10 s for a first generation on a desktop GPU). The batches still keep to `generationBudgetMillisecondsPerFrame`.
