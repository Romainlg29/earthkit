---
'@earthkit/boats': minor
---

Bow spray and bow foam follow the hull's real waterline: the boat measures it from the model in `boat.hull` at its draft
(`boat.waterline`, `boat.measureWaterline()`), so the sheet comes off the stem and along the bow's sides on a ship of any
size and shape instead of two lines at the full beam. Without a model, a pointed bow over the front quarter. New exports:
`measureWaterline`, `waterlineFromShape`, `waterlineHalfWidthAt`, `createWaterline`, `HullWaterline`.
