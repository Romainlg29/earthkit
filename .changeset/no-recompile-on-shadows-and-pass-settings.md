---
'@earthkit/globe': patch
'@earthkit/clouds': patch
---

Fewer freezes on settings changes. The clouds' `shadows` setting is now a uniform: turning it on or off compiles nothing, where it rebuilt every lit shader and the frame's composite before. And a render pass that a plugin registers again under the same name (the clouds' quality, a volumetric toggle) now compiles in the background, the previous frame staying on screen, instead of all at once. Only a pass that goes away, or a new atmosphere, still shows at once.
