---
'@earthkit/globe': patch
---

An imagery layer with an opacity below 1 no longer draws too dark: the ground's blend applied the opacity to the layer's colour twice (once with its alpha), so a layer at opacity 0.5 showed a quarter of its colour over half of what is below. Straight-alpha layers now take the opacity on their alpha only; premultiplied draped layers are unchanged.
