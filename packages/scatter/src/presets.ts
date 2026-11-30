import type { ScatterSettings } from './Scatter.js'

/**
 * Placement rules for common kinds of objects: `new Scatter({ geometry, preset: 'boulders' })`. Any setting passed with
 * one overrides it. The package ships no objects: the geometry is always the app's.
 */
export const SCATTER_PRESETS = {
  /** Woods in patches, on gentle ground below the tree line, about 7 m apart (sized for trees about 10 m high). */
  forest: {
    spacingMeters: 7,
    density: 0.75,
    patchCoverage: 0.5,
    patchSizeMeters: 700,
    slopeDegrees: [0, 35],
    elevationMeters: [1, 2200],
    scale: [0.7, 1.3],
    alignToSurface: 0,
    seed: 1,
    fullDensityDistanceMeters: 400,
    maximumDistanceMeters: 6000,
    thinningCompensation: 0.5,
  },
  /** Sparser, lower woods with more open ground between them. */
  woodland: {
    spacingMeters: 9,
    density: 0.6,
    patchCoverage: 0.35,
    patchSizeMeters: 500,
    slopeDegrees: [0, 30],
    elevationMeters: [1, 1500],
    scale: [0.7, 1.25],
    alignToSurface: 0,
    seed: 2,
    fullDensityDistanceMeters: 400,
    maximumDistanceMeters: 6000,
    thinningCompensation: 0.5,
  },
  /** Objects on steep ground, tilted with it, seen only up close (sized for boulders about 1.5 m across). */
  boulders: {
    spacingMeters: 12,
    density: 0.35,
    patchCoverage: 0.6,
    patchSizeMeters: 300,
    slopeDegrees: [12, 65],
    elevationMeters: [1, 9000],
    scale: [0.5, 2.2],
    alignToSurface: 1,
    seed: 3,
    fullDensityDistanceMeters: 150,
    maximumDistanceMeters: 1500,
    thinningCompensation: 0.3,
  },
} as const satisfies Record<string, ScatterSettings>

export type ScatterPresetName = keyof typeof SCATTER_PRESETS
