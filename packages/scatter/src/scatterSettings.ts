import type { BufferGeometry } from 'three'
import type { NodeMaterial } from 'three/webgpu'

import { compileAttributes, compileDensity, compileObjectSettings, compileVariant, OBJECT_SETTINGS, type ObjectSettingName } from './placementSettings.js'
import type { ScatterLevelOfDetail, ScatterOptions, ScatterSettings } from './scatterTypes.js'

/** The settings keys that change where objects stand or their transforms: a change places them again. */
export const PLACEMENT_KEYS = [
  'spacingMeters',
  'density',
  'patchCoverage',
  'patchSizeMeters',
  'slopeDegrees',
  'elevationMeters',
  'seed',
  'variant',
  'attributes',
  ...(Object.keys(OBJECT_SETTINGS) as ObjectSettingName[]),
] as const

/** Each setting's default (`ScatterSettings` documents them). */
const DEFAULT_SETTINGS: Readonly<ScatterSettings> = {
  spacingMeters: 7,
  density: 0.75,
  patchCoverage: 0.5,
  patchSizeMeters: 700,
  slopeDegrees: [0, 35],
  elevationMeters: [1, 2200],
  scale: [0.7, 1.3],
  rotationDegrees: [0, 360],
  alignToSurface: 0,
  tiltDegrees: 0,
  tiltDirectionDegrees: [0, 360],
  heightOffsetMeters: 0,
  variant: null,
  attributes: {},
  seed: 1,
  fullDensityDistanceMeters: 400,
  maximumDistanceMeters: 6000,
  thinningCompensation: 0.5,
  levelOfDetailCrossfade: 0.2,
  groundTint: null,
  groundTintOpacity: 0.6,
  contactShadowOpacity: 0,
  contactShadowRadius: 1,
  contactShadowDistanceMeters: 300,
  windSwayDegrees: 0,
  windDirectionDegrees: 90,
  windSwayFrequencyHertz: 0.4,
  gpuCulling: true,
}

/**
 * The defaults overridden by `settings`, checked: errors name the setting and the fix.
 * @example
 * import { resolveScatterSettings } from '@earthkit/scatter'
 *
 * const settings = resolveScatterSettings({ spacingMeters: 10, slopeDegrees: [0, 25] })
 * console.log(settings.density) // 0.75, the default
 */
export const resolveScatterSettings = (settings: Partial<ScatterSettings>): ScatterSettings => {
  const defined = Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined)) as Partial<ScatterSettings>
  const resolved: ScatterSettings = { ...DEFAULT_SETTINGS, ...defined }
  const positive = (key: keyof ScatterSettings): void => {
    const value = resolved[key] as number

    if (!(Number.isFinite(value) && value > 0)) throw new Error(`Scatter: ${key} must be a number above 0, got ${value}.`)
  }
  const share = (key: keyof ScatterSettings): void => {
    const value = resolved[key] as number

    if (!(value >= 0 && value <= 1)) throw new Error(`Scatter: ${key} must be between 0 and 1, got ${value}.`)
  }
  const range = (key: keyof ScatterSettings): void => {
    const value = resolved[key] as readonly [number, number]

    if (!Array.isArray(value) || value.length !== 2 || !(value[0] <= value[1])) {
      throw new Error(`Scatter: ${key} must be [minimum, maximum] with the minimum no larger, got ${JSON.stringify(value)}.`)
    }
  }

  positive('spacingMeters')
  positive('patchSizeMeters')
  positive('fullDensityDistanceMeters')
  positive('maximumDistanceMeters')
  compileDensity(resolved.density)
  compileVariant(resolved.variant)
  compileAttributes(resolved.attributes)
  share('patchCoverage')
  share('thinningCompensation')
  share('levelOfDetailCrossfade')
  share('groundTintOpacity')
  share('contactShadowOpacity')
  positive('contactShadowRadius')
  positive('contactShadowDistanceMeters')
  if (!(resolved.windSwayDegrees >= 0 && resolved.windSwayDegrees <= 15)) {
    throw new Error(`Scatter: windSwayDegrees must be between 0 and 15, got ${resolved.windSwayDegrees}.`)
  }

  if (!Number.isFinite(resolved.windDirectionDegrees)) {
    throw new Error(`Scatter: windDirectionDegrees must be a number of degrees (0 north, 90 east), got ${resolved.windDirectionDegrees}.`)
  }

  positive('windSwayFrequencyHertz')
  if (typeof resolved.gpuCulling !== 'boolean') throw new Error(`Scatter: gpuCulling must be true or false, got ${JSON.stringify(resolved.gpuCulling)}.`)

  if (resolved.groundTint !== null && typeof resolved.groundTint !== 'string') {
    throw new Error(`Scatter: groundTint must be a CSS colour string or null, got ${JSON.stringify(resolved.groundTint)}.`)
  }

  range('slopeDegrees')
  range('elevationMeters')
  // Each object setting compiles here, so a mistake throws when set, not in the worker.
  compileObjectSettings(resolved)
  if (!Number.isInteger(resolved.seed)) throw new Error(`Scatter: seed must be an integer, got ${resolved.seed}.`)

  return resolved
}

/**
 * Internal: the levels of detail per geometry (`levelsOfDetail`), checked: a flat array for a single geometry, or an array per
 * geometry. Errors state the fix.
 * @internal
 */
export const resolveLevelsOfDetail = (
  levelsOfDetail: ScatterOptions['levelsOfDetail'],
  geometryCount: number,
): readonly (readonly ScatterLevelOfDetail[] | null)[] => {
  if (levelsOfDetail == null || levelsOfDetail.length === 0) return []

  const nested = levelsOfDetail.every(each => each === null || Array.isArray(each))

  if (!nested && levelsOfDetail.some(each => each === null || Array.isArray(each))) {
    throw new Error('Scatter: levelsOfDetail must be an array of levels, or an array with one per geometry (an array of levels, or null); not both.')
  }

  if (!nested && geometryCount > 1) {
    throw new Error(
      'Scatter: with several geometries, levelsOfDetail needs one array of levels per geometry (null for one without), not a flat array of levels.',
    )
  }

  const lists = (nested ? levelsOfDetail : [levelsOfDetail]) as readonly (readonly ScatterLevelOfDetail[] | null)[]

  if (lists.length !== geometryCount) {
    throw new Error(
      `Scatter: levelsOfDetail must have one entry per geometry (an array of levels, or null) when it is nested; got ${lists.length} for ${geometryCount} geometries.`,
    )
  }

  for (const list of lists) if (list !== null) validateLevelList(list)

  return lists
}

/** Checks one geometry's levels of detail: each a geometry or (last) an impostor, at increasing distances. */
const validateLevelList = (list: readonly ScatterLevelOfDetail[]): void => {
  let previous = 0

  for (const [at, level] of list.entries()) {
    validateLevelShape(level, at === list.length - 1)
    if (!(Number.isFinite(level.distanceMeters) && level.distanceMeters > previous)) {
      throw new Error(`Scatter: levelsOfDetail's distanceMeters must be above 0 and increasing, got ${level.distanceMeters} after ${previous}.`)
    }

    if (level.material !== undefined && (level.material as Partial<NodeMaterial>).isNodeMaterial !== true) {
      throw new Error("Scatter: a level of detail's material must be a node material (MeshStandardNodeMaterial from three/webgpu), not a classic one.")
    }

    previous = level.distanceMeters
  }
}

/** Checks that a level of detail takes a geometry, or an impostor when it is the last. */
const validateLevelShape = (level: ScatterLevelOfDetail | null, last: boolean): void => {
  if (level?.impostor !== undefined) {
    if (level.geometry !== undefined) throw new Error('Scatter: a level of detail takes a geometry or an impostor, not both.')

    if (!last) throw new Error('Scatter: an impostor must be the last of levelsOfDetail: nothing is simpler.')
  } else if ((level?.geometry as Partial<BufferGeometry> | undefined)?.isBufferGeometry !== true) {
    throw new Error('Scatter: each of levelsOfDetail needs a geometry, a BufferGeometry standing on y = 0 with +y up, in metres, or an impostor.')
  }
}
