---
'@earthkit/clouds': minor
---

`quality: 'auto'` judges a window of frames by their mean past the slowest twentieth (`typicalFrameTime`, also behind `framesTooSlow`), not by their median: clouds that drop a fifth of their frames or more now step down, where the median had looked quick. A finer step that proved slow waits twice `CLOUD_RETRY_WINDOWS` before its next try, and twice as long after each more.
