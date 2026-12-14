import type { Node } from 'three/webgpu'

import type { WaveFieldOptions } from './WaveField.js'

/**
 * Above this height the longest cascade has faded out everywhere (a pixel spans more than two of its 12.5 m texels even
 * straight down; on the GPU path, whose filtered waves reach farther, they fade out from 60 % of it), so `update` skips
 * the simulation, metres.
 */
export const WAVE_MAXIMUM_CAMERA_HEIGHT_METERS = 30_000
/**
 * Texels per side of each cascade on the GPU. Four times the CPU's: each tile then holds four times the wavelengths, so
 * the waves that show at a given distance come from a longer tile and its repeats are far apart.
 */
export const WAVE_COMPUTE_GRID_SIZE = 256
/** The CPU's simulation (WebGL2) is never coarser than this many texels a side. */
export const WAVE_MINIMUM_CPU_GRID_SIZE = 32

/**
 * Texels a side of the CPU's simulation for a GPU size: a quarter of it, from `WAVE_MINIMUM_CPU_GRID_SIZE`, so a lower
 * quality level costs less on WebGL2 too (64 at 256, 32 at 128 and below).
 * @example
 * import { cpuGridSizeFor } from '@earthkit/water/nodes'
 *
 * // The CPU's grid for the GPU's 256 texels: 64.
 * const gridSize = cpuGridSizeFor(256)
 */
export const cpuGridSizeFor = (computeGridSize: number): number => {
  return Math.max(WAVE_MINIMUM_CPU_GRID_SIZE, computeGridSize / 4)
}

/** The wave field read at a fragment, as shader nodes: what a sea's shading builds its look from. */
export interface WaveSurfaceNodes {
  /** Where the fragment lies on the wave plane: metres east and north of its anchor. */
  plane: Node<'vec2'>
  /** The resolved waves' slope at the fragment, east and north, dimensionless. 0 where the waves fade out. */
  slope: Node<'vec2'>
  /**
   * The slope variance the drawn waves carry at the fragment: what roughness need not stand for any more. On the GPU
   * path, the cascades' variance less what their filtered slopes leave inside the pixel, so it falls below 0 on a patch
   * rougher than their average: the roughness then stands for more than their whole.
   */
  resolvedMeanSquareSlope: Node<'float'>
  /** The wave plane's east and north axes, in world space. */
  east: Node<'vec3'>
  north: Node<'vec3'>
  /**
   * The whitecap foam at the fragment, 0 to 1. On the GPU path, the breaking crests of the drawn waves (their Jacobian),
   * covering the whitecap share; where no wave is drawn, and on the CPU path, that share spread evenly.
   */
  foam: Node<'float'>
  /**
   * The bubble cloud under the surface at the fragment, 0 to 1: where crests broke in the last few seconds
   * (`WAVE_BUBBLE_LIFETIME_SECONDS`), spread wider than their foam. On the GPU path only, fading out with the drawn
   * waves: 0 beyond them and on the CPU path. Optional, so nodes built by hand still type: none counts as 0.
   */
  bubbles?: Node<'float'>
}

/** The wave field's options, and the GPU simulation's size and cost. */
export interface WaveSurfaceOptions extends WaveFieldOptions {
  /** Texels a side of the GPU's simulation, a power of two: finer waves, at four times the cost per doubling. Default: `WAVE_COMPUTE_GRID_SIZE`. */
  computeGridSize?: number
  /** Close-up ripples and foam broken into cells in the fragments. Default: true. */
  detail?: boolean
  /** Steps the GPU's simulation every this many updates (2 halves its cost; the waves move at half the frame rate). Default: 1. */
  framesPerSimulationStep?: number
}

/** How long the foam's streaks grow per m/s of wind beyond 8 m/s, against their width: 5 at 18 m/s. */
export const WAVE_FOAM_STREAK_STRETCH_PER_METER_PER_SECOND = 0.4
