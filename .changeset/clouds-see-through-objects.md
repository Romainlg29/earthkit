---
'@earthkit/globe': patch
'@earthkit/clouds': patch
---

See-through objects on `TRANSLUCENT_LAYER` no longer vanish against clouds: `@earthkit/clouds` draws its clouds behind them or over them by their distance. `getTranslucentOnScreen` (`@earthkit/globe/nodes`) gives a render pass of your own what that layer drew at the pixel.
