import type { Terrain } from '@earthkit/globe'
import type { Camera, Object3D } from 'three'
import type { Node, WebGPURenderer } from 'three/webgpu'

import type { WaveBathymetry } from './WaveBathymetry.js'
import type { WaveInteraction } from './WaveInteraction.js'

/** Cells from the centre to the edge of each ring of the mesh (a ring is twice this across). */
export const WAVE_MESH_RESOLUTION = 48
/** Rings of the mesh, each twice the cell size of the one inside it. */
export const WAVE_MESH_LEVELS = 10
/** The finest cell the mesh lays, metres: right at the water, the short chop becomes geometry. */
export const WAVE_MESH_MINIMUM_CELL_METERS = 2 ** -6
/**
 * How far ahead of the camera the rings centre, as a share of where the view's centre meets the sea: the fine rings
 * then lie in view rather than under and behind the camera.
 */
export const WAVE_MESH_LOOK_AHEAD_SHARE = 0.5
/** The farthest the rings centre ahead of the camera, in camera heights: the sea at the bottom of the view stays fine. */
export const WAVE_MESH_LOOK_AHEAD_HEIGHTS = 4
/**
 * Above this height over the sea the mesh is not drawn, metres: its displacement no longer shows, and the terrain's
 * waves (normals only) are enough.
 */
export const WAVE_MESH_MAXIMUM_CAMERA_HEIGHT_METERS = 1500
/**
 * Below this height over the sea the mesh's shallows (the seafloor and surf it alone knows) show in full, metres: from
 * here up to `WAVE_MESH_MAXIMUM_CAMERA_HEIGHT_METERS` they fade out, so the terrain's sea, which knows neither, takes
 * over with no step.
 */
export const WAVE_MESH_SHALLOWS_FULL_HEIGHT_METERS = 1000
/** How quickly the mesh's shallows follow the camera's height, seconds (exponential): a jump in height still eases. */
export const WAVE_MESH_SHALLOWS_FADE_SECONDS = 0.4

/** What the sea looks like on the mesh, from the waves at the fragment: the plugin's own shading. */
export interface WaveMeshShading {
  color: Node<'vec3'>
  roughness: Node<'float'>
  /** Light the water sends out of itself (the sun's light scattered through the crests), radiance. */
  emissive?: Node<'vec3'>
  /**
   * The surface seen from below, radiance: when a crest rises over the camera, it sees the waves' underside. Without it,
   * the underside is dark.
   */
  underside?: Node<'vec3'>
}

/** The geometry at a fragment of the mesh, in the wave plane's frame (x east, y north, z up), for its shading. */
export interface WaveMeshView {
  /** The surface's normal, unit. */
  normal: Node<'vec3'>
  /** Towards the camera, unit. */
  toCamera: Node<'vec3'>
  /** How high the waves lift the surface here over the water's level, metres (negative in a trough). */
  waveHeightMeters: Node<'float'>
  /** The sea state's significant wave height, metres: what a crest's height compares with. */
  significantWaveHeightMeters: Node<'float'>
}

/** The ground under a fragment of the mesh, for its shading. */
export interface WaveMeshGround {
  /**
   * How far the seafloor lies below the water, metres: from the terrain's elevation where it holds the depth, else from
   * the nearest shore down the seafloor's slope (`seafloorSlope`); very deep where neither is known.
   */
  depthMeters: Node<'float'>
  /** How much `depthMeters` is known, 0 to 1: the seafloor shows through the water only as much. */
  seafloorWeight: Node<'float'>
  /** 1 in the surf zone, where the surf breaks (0 elsewhere): the water there is churned and clouded with sand. */
  surfZone: Node<'float'>
}

/**
 * The seafloor shown through the mesh at a point, and how much each of its sources knows of it.
 *
 * @internal
 */
export interface WaveSeafloor {
  /** Below the water, metres: the terrain's depth where known, else the slope from the shore. */
  depthMeters: Node<'float'>
  /** How much the terrain's elevation gives the depth, 0 to 1: the terrain's sea beyond the mesh shows it too. */
  elevationWeight: Node<'float'>
  /** How much the bathymetry or the slope from the shore give it, 0 to 1: the mesh alone shows them. */
  shoreWeight: Node<'float'>
}

/** What the mesh needs of the earth to read the ground under it: without it, it lies at sea level over everything. */
export interface WaveMeshGroundSource {
  renderer: WebGPURenderer | undefined
  terrain: Terrain | null
  /** The object whose frame is ECEF. */
  earth: Object3D
  /** The seafloor's depth from elevation tiles (`Water.bathymetry`), or null for none. */
  bathymetry?: WaveBathymetry | null
  /**
   * The camera the mesh is drawn for: only its blocks that can be in this camera's view are drawn. Without it, the
   * whole mesh is drawn.
   */
  camera?: Camera
}

/** Seawater's index of refraction for visible light. */
export const WATER_INDEX_OF_REFRACTION = 1.34

/** The shape of the sea mesh: its rings and the wakes it shows. */
export interface WaveMeshOptions {
  /** Cells from the centre to the edge of each ring. Default: `WAVE_MESH_RESOLUTION`. */
  resolution?: number
  /** Rings. Default: `WAVE_MESH_LEVELS`. */
  levels?: number
  /** Waves that pressures make (boats' wakes), added to the wind's: their height, slopes and foam. Default: none. */
  interaction?: WaveInteraction
}

/** How much of the interactive waves' foam stands for bubbles under it (a wake's turquoise glow), 0 to 1. */
export const WAVE_MESH_INTERACTION_BUBBLE_SHARE = 0.7

/**
 * Throws when `resolution` is not a multiple of 4 of at least 24.
 *
 * @internal
 */
export const checkResolution = (resolution: number): void => {
  if (!Number.isInteger(resolution) || resolution < 24 || resolution % 4 !== 0) {
    throw new Error(`WaveMesh: resolution must be a multiple of 4 of at least 24 (cells from the centre to a ring's edge), got ${resolution}.`)
  }
}

/**
 * Throws when the surf's height, period or direction is not a finite number in range, saying which.
 *
 * @internal
 */
export const checkSurf = (heightMeters: number, periodSeconds: number, directionDegrees: number): void => {
  if (!(heightMeters >= 0) || !Number.isFinite(heightMeters)) {
    throw new Error(`WaveMesh: the surf's height must be a finite number of metres of at least 0, got ${heightMeters}.`)
  }

  if (!(periodSeconds > 0) || !Number.isFinite(periodSeconds)) {
    throw new Error(`WaveMesh: the surf's period must be a positive number of seconds, got ${periodSeconds}.`)
  }

  if (!Number.isFinite(directionDegrees)) {
    throw new Error(`WaveMesh: the surf's direction must be a finite number of degrees (270: from the west), got ${directionDegrees}.`)
  }
}

/**
 * The way a wave from `fromDegrees` (clockwise from north, where it comes from) runs: radians from east towards north.
 *
 * @internal
 */
export const directionTowards = (fromDegrees: number): number => {
  return Math.PI / 2 - ((fromDegrees + 180) * Math.PI) / 180
}
