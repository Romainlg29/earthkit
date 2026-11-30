---
'@earthkit/water': patch
---

Under WebGPU the wave textures are mipmapped with their slopes' mean square (LEAN mapping, Olano & Baker 2010; Bruneton,
Neyret & Holzschuch 2010): each tile is read at the level of the pixel's footprint, filtered instead of faded out, and
the slope variance it hides inside the pixel becomes roughness texel by texel instead of the tile's average. The longest
tile now carries on, filtered, to where a pixel spans 100 to 400 m (`WAVE_FILTERED_FADE_LEVELS`), so the swell breaks up
the sun's glint far off. One small compute dispatch per mip level; no extra texture read per pixel near the camera, two
beyond. The CPU path (WebGL2) is unchanged.
