---
'@earthkit/clouds': minor
---

The volumetric clouds' noise is generated in a worker, so the page no longer spends about a second of its main thread on it (in long tasks of 100 to 250 ms) when the clouds first appear. Where no worker can start, it is generated on the main thread as before, a row at a time. The worker is bundled as `dist/noise-worker.js` and started with `new Worker(new URL(…, import.meta.url))`, which Vite, webpack 5 and Rollup follow; new `CloudOptions.createNoiseWorker` (and `<Clouds createNoiseWorker>`) takes another factory, or null for the main thread, and `createCloudNoiseWorker` starts the package's own.
