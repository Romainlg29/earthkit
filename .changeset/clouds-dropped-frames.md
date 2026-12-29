---
'@earthkit/clouds': minor
---

`quality: 'auto'` judges a window of frames by their mean past the slowest twentieth (`typicalFrameTime`, also behind `framesTooSlow`), not by their median: clouds that drop a fifth of their frames or more now step down, where the median had looked quick. A finer step that proved slow waits twice `CLOUD_RETRY_WINDOWS` before its next try, and twice as long after each more. A lone slow window under 40 frames per second no longer steps down: it takes two in a row, so other work on the device does not soften the clouds. Once lowering the resolution has gained nothing, frames as slow (the slowest window of those steps) no longer step down, so a device whose frames drop for other reasons keeps its finest resolution.
