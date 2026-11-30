---
'@earthkit/water': minor
---

The seafloor seen through the shallows on the wave mesh is refracted by the waves (Snell, one step of depth × tan of the refracted angle) and lit by caustics: the sunlight the drawn waves focus, from their curvature where the sun's refracted ray crossed them (1 / |Jacobian| of the refracted rays' map), blurring with depth, fading out from 10 to 20 m, in sun shadows and with the sky's share of the light. New `caustics` setting (strength, 1 physical by default, 0 off, up to 4), and `refractedSeafloorOffset`, `causticIntensity`, `causticFocusingPerMeter`, `causticSourceOffset`, `refractedSunDirection` and `refractIntoWater` for the maths.
