---
'@earthkit/boats': patch
---

The spray's shader compiles in the background from the frame a boat is added, so a boat throwing its first spray no longer stalls the frame on the GPU's compile.
