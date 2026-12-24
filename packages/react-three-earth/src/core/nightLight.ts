import type { Vector3 } from 'three'
import { float, smoothstep } from 'three/tsl'
import type { Node } from 'three/webgpu'

/** The sun's height over the horizon, as a sine, where lights start to come on (1 degree up) and where all burn (7 degrees down). */
const DUSK_SINE = Math.sin(Math.PI / 180)
const NIGHT_SINE = Math.sin((-7 * Math.PI) / 180)

/**
 * How far night has fallen where the sun stands at `sunHeightSine` (the sine of its elevation): 0 by day, 1 once it is dark.
 *
 * @internal
 * @hot
 */
export const nightShare = (sunHeightSine: number): number => {
  const share = Math.min(Math.max((DUSK_SINE - sunHeightSine) / (DUSK_SINE - NIGHT_SINE), 0), 1)

  return share * share * (3 - 2 * share)
}

/**
 * `nightShare` in a shader.
 *
 * @internal
 */
export const nightShareNode = (sunHeightSine: Node<'float'>): Node<'float'> => {
  return float(1).sub(smoothstep(NIGHT_SINE, DUSK_SINE, sunHeightSine)) as unknown as Node<'float'>
}

/**
 * `nightShare` at an ECEF position, for a sun direction in ECEF.
 *
 * @internal
 * @hot
 */
export const nightShareAt = (position: Vector3, sunDirection: Vector3): number => nightShare(position.dot(sunDirection) / Math.max(position.length(), 1))
