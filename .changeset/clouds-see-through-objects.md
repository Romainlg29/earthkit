---
'@earthkit/globe': patch
'@earthkit/clouds': patch
---

See-through objects on `TRANSLUCENT_LAYER` no longer vanish against clouds: `@earthkit/clouds` draws its clouds behind them or over them by their distance. Within a layer's heights, an object fades into its clouds over about 300 m. `getTranslucentOnScreen` (`@earthkit/globe/nodes`) gives a render pass of your own what that layer drew at the pixel.
