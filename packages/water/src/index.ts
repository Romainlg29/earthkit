export { WATER_PRESETS, type WaterPreset, type WaterPresetValues } from './presets.js'
export { computeGroupMilliseconds, tracksGpuTimestamps, WATER_GPU_TIME_RESOLVE_FRAMES, type WaterGpuTimes } from './gpuTimes.js'
export {
  DEFAULT_SWELL_PERIOD_SECONDS,
  detectWaterQuality,
  isSoftwareRenderer,
  WATER_QUALITY_LEVELS,
  WATER_SLOW_FRAME_SECONDS,
  WATER_SLOW_SECONDS,
  type WaterOptions,
  type WaterQuality,
  type WaterQualityLevel,
  type WaterSettings,
  type WaterState,
  type WaterSwell,
} from './waterSettings.js'
export { resolveState as resolveWaterState } from './waterState.js'
export { Water } from './Water.js'
export { WAVE_BATHYMETRY_ERROR_TARGET_PIXELS, WAVE_BATHYMETRY_MEMORY_BUDGET_BYTES, WaveBathymetry, type WaterBathymetry } from './waves/WaveBathymetry.js'
export {
  WAVE_CASCADE_LENGTHS_METERS,
  WAVE_GRID_SIZE,
  WAVE_REPEAT_PERIOD_SECONDS,
  WaveField,
  type WaveCascade,
  type WaveFieldOptions,
} from './waves/WaveField.js'
export {
  hullCorners,
  WAVE_BUOYANCY_RESPONSE_SECONDS,
  WaveBuoyancy,
  type WaveBuoyancyHull,
  type WaveBuoyancyOptions,
  type WaveBuoyancyState,
} from './waves/WaveBuoyancy.js'
export {
  WAVE_PROBE_CAPACITY,
  WAVE_PROBE_ITERATIONS,
  WAVE_PROBE_KEPT_READING_METERS,
  WaveProbe,
  type WaveProbeConstructorOptions,
  type WaveProbeOptions,
  type WaveProbePoint,
  type WaveProbeSample,
} from './waves/WaveProbe.js'
export { WaveProbePool, WaveProbeSlots, type WaveProbePoolMember } from './waves/WaveProbePool.js'
export {
  WAVE_INTERACTION_GRID_SIZE,
  WAVE_INTERACTION_PRESSURE_CAPACITY,
  pressureRamp,
  WaveInteraction,
  WavePressure,
  type WavePressureOptions,
  type WavePressurePose,
} from './waves/WaveInteraction.js'
export { InlandWater, type InlandWaterFlow, type InlandWaterOptions } from './inland/InlandWater.js'
export { DEFAULT_INLAND_WATER_SETTINGS, type InlandWaterSettings } from './inland/inlandWaterSettings.js'
export {
  riverWidthMeters,
  type InlandWaterData,
  type InlandWaterFeature,
  type InlandWaterGeometry,
  type InlandWaterLineOptions,
  type InlandWaterSource,
} from './inland/inlandWaterFeatures.js'
