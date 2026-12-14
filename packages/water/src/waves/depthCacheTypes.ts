import type { Object3D } from 'three'
import type { Node, WebGPURenderer } from 'three/webgpu'
import type { Terrain } from '@earthkit/globe'

import type { WaveBathymetry } from './WaveBathymetry.js'

/**
 * What the cache knows of the ground at a point of the wave plane.
 *
 * @internal
 */
export interface WaveGround {
  /** 1 over water (as the terrain says), 0 over land and where no tile was drawn; 1 everywhere without a terrain. */
  water: Node<'float'>
  /**
   * The water's level over the wave plane, metres: sea level (`seaLevelOverPlaneMeters`) raised by the water's own level
   * where the terrain draws it elsewhere (a lake, a sea on the geoid).
   */
  surfaceMeters: Node<'float'>
  /** How far the seafloor lies below sea level, metres (0 on land; very deep where unknown); from the terrain's elevation. */
  depthMeters: Node<'float'>
  /** 1 where a tile was drawn into the cache, 0 where it knows nothing. */
  known: Node<'float'>
}

/**
 * The seafloor's depth from the bathymetry (`Water.bathymetry`) at a point of the wave plane.
 *
 * @internal
 */
export interface WaveSeafloorDepth {
  /** The seafloor's height over the bathymetry's sea level, metres: negative below it. */
  elevationMeters: Node<'float'>
  /** 1 where a bathymetry tile was drawn, 0 where it knows nothing (no bathymetry, a tile not loaded, off the cache). */
  known: Node<'float'>
}

/**
 * Where the shore lies from a point of the wave plane, for the surf.
 *
 * @internal
 */
export interface WaveShore {
  /** How far the nearest shore lies, metres: positive over water, negative over land. */
  distanceMeters: Node<'float'>
  /** Towards the nearest shore on the plane (east, north), unit: the way the surf runs. */
  towardsShore: Node<'vec2'>
  /** 1 where a shore was found in the cache, 0 where none is in reach (and outside it). */
  known: Node<'float'>
}

/**
 * What the cache needs of the earth to draw the ground under the mesh (`WaveMesh`'s ground source holds it).
 *
 * @internal
 */
export interface WaveDepthCacheSource {
  renderer: WebGPURenderer | undefined
  terrain: Terrain | null
  /** The object whose frame is ECEF. */
  earth: Object3D
  /** The seafloor's depth from elevation tiles (`Water.bathymetry`), or null for none. */
  bathymetry?: WaveBathymetry | null
}

/**
 * A rectangle of the plane's texels the cache draws: its south-west corner (column, row) and its size.
 *
 * @internal
 */
export interface WaveDepthCacheStrip {
  west: number
  south: number
  width: number
  height: number
}
