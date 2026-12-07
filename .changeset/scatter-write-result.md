---
'@earthkit/scatter': patch
---

Placing objects on a tile is about 15% faster: the instances are sorted and grouped by variant with typed arrays and a counting sort, and the per-instance matrix and length maths no longer allocate. The placed objects are the same (up to last-bit rounding), and objects whose `variant` expression gives NaN now count as variant 0 instead of upsetting the variant groups.
