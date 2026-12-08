---
'@earthkit/globe': patch
---

`compileInBackground`'s `onReady` waits for the pipeline the object draws with now: a pipeline replaced while it compiled (a change of shader) or a failed compile no longer calls it early.
