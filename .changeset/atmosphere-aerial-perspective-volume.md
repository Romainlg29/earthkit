---
'@earthkit/globe': minor
---

New, opt-in: the haze on geometry within 256 km can come from a small precomputed volume (32 × 32 cells across the screen, 32 depth slices, refilled once per frame, after Hillaire 2020) instead of evaluating the atmosphere model for every pixel, within about 1/255 of the exact lookup on average. Turn it on with `aerialPerspectiveVolume` on `Atmosphere` and `<Atmosphere>`, or per pass with the `volume` option of `createAerialPerspective`. Also new: `AerialPerspectiveVolume` and `AtmosphereContext.getAerialPerspectiveVolume`.
