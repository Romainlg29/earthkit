// What a frame allocates (checks/allocations.mjs). The ceilings leave margin over the values measured; lower them as they fall.
// Boxed matrices do not come back on every run of a build that boxes them: `unboxedUniforms.test.ts` guards the causes.

/** check name → assertions on its result, each [description, passes]. */
export const EXPECTATIONS = {
  'allocations per frame, at rest': result => [
    ["three.js's own frame work was measured", result.threeBytesPerFrame > 0],
    ['writing matrices and uniforms boxes no numbers (under 4 KB a frame)', result.matrixAndUniformBytesPerFrame < 4_000],
    ["the packages' own code allocates under 4 KB a frame", result.packageBytesPerFrame < 4_000],
  ],
  // With raster, hillshade and colour relief layers, whose paint values arrive from a worker.
  'allocations per frame, camera turning': result => [
    ["three.js's own frame work was measured", result.threeBytesPerFrame > 0],
    ['writing matrices and uniforms boxes no numbers (under 4 KB a frame)', result.matrixAndUniformBytesPerFrame < 4_000],
    ["the packages' own code allocates under 30 KB a frame", result.packageBytesPerFrame < 30_000],
  ],
}
