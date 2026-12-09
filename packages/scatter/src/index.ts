export { createScatterWorker, resolveScatterSettings, Scatter, scatterAttribute, scatterAttributeName, type ScatterDensitySample, type ScatterDensitySampler, type ScatterAvoidance, type ScatterInspection, type ScatterLevelOfDetail, type ScatterObject, type ScatterOptions, type ScatterSettings, type ScatterTileEvent } from './Scatter.js'
export { createFoliageMaterial, scatterRandom, type FoliageMaterialOptions } from './foliage.js'
export { gridPosition, ScatterImpostor, viewBasis, viewDirection, type ScatterImpostorOptions } from './impostor.js'
export {
  cellLevel,
  cellRandom,
  cellSizeRadians,
  chosenCell,
  EARTH_MEAN_RADIUS_METERS,
  hashIntegers,
  MAXIMUM_SCATTER_LEVEL,
  patchWeight,
  regionCandidates,
  startLevelForRegion,
  valueNoise,
  visibleCount,
  type ScatterCandidate,
} from './placement.js'
export {
  compileScatterExpression,
  SCATTER_INPUTS,
  type CompiledScatterExpression,
  type ScatterExpression,
  type ScatterExpressionContext,
  type ScatterInput,
} from './expression.js'
export { MAXIMUM_SCATTER_ATTRIBUTES, runPlacement, sampleGrid, toGeodetic, type PlacementRequest, type PlacementResponse, type PlacementResult, type PlacementSettings } from './placementTask.js'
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
} from './ScatterFeatureMap.js'
