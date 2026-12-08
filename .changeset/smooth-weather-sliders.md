---
'@earthkit/globe': patch
'@earthkit/water': patch
---

Dragging a weather slider no longer freezes the page. `EarthRenderPipeline` keeps what it built when a pass is added or removed (rain or lightning starting) and builds again only the steps after it, so the clouds' and the aerial perspective's shaders are not compiled again. The sea computes a new wind's 256² spectrum once a frame however often it is set, three times faster, reuses what a new direction leaves as it was, writes only the cells that hold waves and uploads the waves' wavenumbers only when the water changes, and skips a sea state that did not change. `WaveField.writeSpectrum` takes the spectrum array only, and `writeWaves` the waves'.
