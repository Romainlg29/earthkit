---
'@earthkit/draw': patch
'@earthkit/measure': patch
'@earthkit/geocoder': patch
'@earthkit/compare': patch
'@earthkit/controls': patch
---

Every export now has JSDoc with an `@example` that typechecks against the source (`pnpm check:examples`, and oxlint's `require-jsdoc` and `require-example` fail the build on a missing one).
