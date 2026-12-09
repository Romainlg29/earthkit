---
'@earthkit/globe': patch
---

Adding the first imagery layer of a kind (a map style over raster imagery, for example) no longer compiles the terrain's
shader in the frame: the terrain's layer shader no longer reads three's screen size uniform, whose place in the shared
render uniforms changed from build to build, so the tiles now reuse the shader the terrain compiled ahead of time.
