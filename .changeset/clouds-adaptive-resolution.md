---
'@earthkit/clouds': minor
---

Clouds on `quality: 'auto'` keep up with slow GPUs, and get finer again when there is room. They keep measuring frames while they show instead of deciding once, step the resolution down in smaller steps to a sixth of the screen's width and height (`CLOUD_ULTRA_RESOLUTION_SCALES`, `CLOUD_LOW_RESOLUTION_SCALES`), and try a step back up while frames are under `CLOUD_FAST_FRAME_SECONDS`, judged on `CLOUD_TRY_SAMPLES` frames; a resolution left as slow is tried again after `CLOUD_RETRY_WINDOWS` windows, twice as long after each failed try, and the volume comes back the same way once given up. Under 0.3 of the screen the clouds are rebuilt from 16 frames of offsets, so the lowest resolutions stay sharp. Giving the volume up shrinks its reach by the same share each second over four seconds instead of taking it off between two frames.
