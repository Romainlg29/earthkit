---
'@earthkit/globe': patch
---

Removing a render pass (turning the clouds or a screen effect off) compiles the pipeline's new composite in the
background, as adding one does, instead of freezing the page while it compiles. The output shown meanwhile skips the
removed pass from the next frame (a pass whose output is a texture node draws until the new output shows). What a pass owns (`disposeOnRebuild`) is still freed when the output that drew it goes.
