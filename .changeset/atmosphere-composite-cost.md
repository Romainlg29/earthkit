---
'@earthkit/globe': minor
---

The atmosphere's full-screen composite is cheaper, with the same picture: its shader is 40% smaller (232 KB of WGSL down to 140 KB, 81 texture reads down to 47, 175 exponentials down to 50) and about a third faster on the CPU rasteriser. The geometry and what the scene draws over the sky share one aerial-perspective and fog lookup, the Moon's light in the haze reuses the sun's transmittance, the scene's colour is read once, and the height fog takes each exponential once. With `aerialPerspectiveVolume` on, the composite no longer also runs the volume's fill for every pixel. New types: `SkyRadianceToPoint`, what `AtmosphereModel.getSkyRadianceToPoint` returns, with `radianceFromLight` for a second light, and `AerialPerspectiveHaze`.

Breaking for a subclass of `AerialPerspectiveNode`: `AerialPerspectivePixel` gained the required fields `color` (the scene's colour) and `haze`, and an override of `shadeGeometry` or `overSky` must now fill `pixel.haze` instead of assigning the pixel's luminance; the new `hazeLight` applies the haze to the colour once. An override that still assigns the luminance itself and leaves `pixel.haze` untouched gets no haze applied after it: its result is drawn as it is.
