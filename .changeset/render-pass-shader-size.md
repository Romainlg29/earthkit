---
'@earthkit/globe': patch
---

The final shader no longer doubles in size with every render pass: a pass's input is written once instead of into both branches of the switch that skips a removed pass. Five passes over the atmosphere went from 5.6 MB of shader code to 0.43 MB, so effects and cloud layers compile much sooner.
