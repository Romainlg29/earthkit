---
"@earthkit/globe": patch
---

Gaussian splats take less GPU time: their depth is written without discarding a fragment, and the faintest ones (under 2 % of a pixel's colour) are thinned out, their sum kept.
