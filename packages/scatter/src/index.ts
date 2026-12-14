export {
  createScatterWorker,
  resolveScatterSettings,
  Scatter,
  scatterAttribute,
  scatterAttributeName,
  type ScatterDensitySample,
  type ScatterDensitySampler,
  type ScatterAvoidance,
  type ScatterInspection,
  type ScatterLevelOfDetail,
  type ScatterObject,
  type ScatterOptions,
  type ScatterSettings,
  type ScatterTileEvent,
} from './Scatter.js'
export { createFoliageMaterial, scatterRandom, type FoliageMaterialOptions } from './foliage.js'
export { gridPosition, ScatterImpostor, viewBasis, viewDirection, type ScatterImpostorOptions } from './impostor.js'
export {
  compileScatterExpression,
  SCATTER_INPUTS,
  type CompiledScatterExpression,
  type ScatterExpression,
  type ScatterExpressionContext,
  type ScatterInput,
} from './expression.js'
export {
  fetchPixels,
  mercatorFromGeographic,
  parseColor,
  SCATTER_DENSITY_TILES_PER_REGION,
  ScatterDensityMap,
  validateScatterDensityMapOptions,
  zoomForRegion,
  type ScatterDensityBounds,
  type ScatterDensityChannel,
  type ScatterDensityMapOptions,
  type ScatterDensityTiles,
  type ScatterPixelLoader,
  type ScatterPixels,
} from './ScatterDensityMap.js'
export {
  fillPolygon,
  polygonsOf,
  ScatterFeatureMap,
  toFeatures,
  validateScatterFeatureMapOptions,
  type ScatterFeature,
  type ScatterFeatureData,
  type ScatterFeatureGeometry,
  type ScatterFeatureMapOptions,
  type ScatterFeatureSource,
  type ScatterFillGrid,
  type ScatterFillPolygon,
} from './ScatterFeatureMap.js'
export type { ScatterRegion } from './placement/seededBlocks.js'
