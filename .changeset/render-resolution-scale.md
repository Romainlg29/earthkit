---
'@earthkit/globe': minor
---

`resolutionScale` on `<RenderPipeline>` and `EarthRenderPipeline`: draw the 3D scene and its composite at a share of the canvas's width and height, FXAA scaling the picture up. `'auto'` lowers it (0.85, 0.7, then 0.6, `AUTO_RESOLUTION_SCALES`) while frames are slower than 50 per second, and raises it again once they are quick; a 30 Hz display or a busy main thread keeps full resolution. `currentResolutionScale` reads the scale drawn now, and `earth.frameIntervalSeconds` the time of a frame the one before asked for. Default 1.
