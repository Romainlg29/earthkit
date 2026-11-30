---
'@earthkit/globe': patch
---

Custom vector layer modules load under webpack too: the worker's URL import carries `webpackIgnore`, so webpack (and Next.js with webpack) leaves it to the browser instead of turning it into a context module.
