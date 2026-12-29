---
'@earthkit/clouds': minor
---

`quality: 'auto'` judges a window of frames by the time a quarter of them take longer than (`slowFrameTime`, also behind `framesTooSlow`), not by their median: clouds that drop every third frame now step down, where the median had looked quick. A finer step that proved slow waits twice `CLOUD_RETRY_WINDOWS` before its next try, and twice as long after each more.
