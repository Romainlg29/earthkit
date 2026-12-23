import type { Atmosphere } from '@earthkit/globe'
import type { Camera, Material } from 'three'

import type { CloudLighting } from './cloudLighting.js'
import type { CloudMarch } from './cloudMarch.js'
import type { CloudViewNodes } from './cloudNodes.js'
import type { CloudQuality } from './cloudSettings.js'
import type { CloudShading } from './cloudShading.js'

/**
 * What `CloudPass` reads from its `Clouds`: the layer's shading, lighting and marches, the camera's nodes per build, the
 * quality, and when the pass's material compiles.
 *
 * @internal
 */
export interface CloudPassHost {
  shading: CloudShading
  lighting: CloudLighting
  march: CloudMarch
  createViewNodes: (camera: Camera) => CloudViewNodes
  quality: () => CloudQuality
  /** The share of the screen's width and height to draw the clouds at now. */
  resolutionScale: () => number
  /** The layer's base, metres above the ellipsoid. */
  baseMeters: () => number
  /** The pass is built, under this atmosphere (not on screen yet). */
  built: (atmosphere: Atmosphere | null) => void
  /** The material compiling in the background (null for none), and the one that has compiled. */
  compiling: (material: Material | null) => void
  compiled: (material: Material) => void
  /** The shafts' pass compiled: frames to show and settle them. */
  showersCompiled: () => void
}
