import { use, useLayoutEffect } from 'react'

import type { ScatterSettings } from '../Scatter.js'
import { ScatterContext } from './context.js'

const useScatterPart = (part: string, on: Partial<ScatterSettings>, off: Partial<ScatterSettings>): void => {
  const scatter = use(ScatterContext)

  if (scatter === null) throw new Error(`<${part}> must sit inside <Scatter>.`)

  const key = JSON.stringify(on)

  useLayoutEffect(() => {
    // `setSettings` replaces: keep everything else, siblings included.
    scatter.setSettings({ ...scatter.settings, ...on })

    return () => scatter.setSettings({ ...scatter.settings, ...off })
    // The settings by value, so an inline object never re-applies.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scatter, key])
}

/** The props of `<ScatterGroundTint>`. */
export interface ScatterGroundTintProps {
  /** A colour (CSS, such as `'#1f3d24'`) the ground is tinted with where objects would stand, past the distances they thin out at. */
  color: string
  /** How much the tint covers the ground under full patches, from 0 to 1. Default: 0.6. */
  opacity?: number
}

/**
 * Tints the ground where the enclosing `<Scatter>`'s objects would stand, past the distances they thin out at, so woods
 * still read as woods out to the horizon. On while mounted; procedural patches only (not with a density map or a surface).
 * @example
 * import { Scatter, ScatterGroundTint } from '@earthkit/scatter/react'
 * import { ConeGeometry } from 'three'
 *
 * const treeGeometry = new ConeGeometry(2, 8, 6).translate(0, 4, 0)
 *
 * export const Woods = () => (
 *   <Scatter name="trees" geometry={treeGeometry}>
 *     <ScatterGroundTint color="#1d3b22" opacity={0.6} />
 *   </Scatter>
 * )
 */
export const ScatterGroundTint = ({ color, opacity = 0.6 }: ScatterGroundTintProps): null => {
  useScatterPart('ScatterGroundTint', { groundTint: color, groundTintOpacity: opacity }, { groundTint: null, groundTintOpacity: 0.6 })

  return null
}

/** The props of `<ScatterContactShadow>`. */
export interface ScatterContactShadowProps {
  /** How dark the soft shadow is at each object's centre, from 0 to 1. Default: 0.6. */
  opacity?: number
  /** The shadow's radius, as a share of the object's own widest reach from its axis. Default: 1. */
  radius?: number
  /** Out to this distance from the camera, in metres, shadows show, fading over the last quarter. Default: 300. */
  distanceMeters?: number
}

/**
 * Draws a soft dark disc on the ground under each of the enclosing `<Scatter>`'s objects, so they stand on the ground
 * instead of floating over it. On while mounted; mounting it adds one cheap draw per tile.
 * @example
 * import { Scatter, ScatterContactShadow } from '@earthkit/scatter/react'
 * import { ConeGeometry } from 'three'
 *
 * const treeGeometry = new ConeGeometry(2, 8, 6).translate(0, 4, 0)
 *
 * export const Woods = () => (
 *   <Scatter name="trees" geometry={treeGeometry}>
 *     <ScatterContactShadow opacity={0.7} radius={1.2} />
 *   </Scatter>
 * )
 */
export const ScatterContactShadow = ({ opacity = 0.6, radius = 1, distanceMeters = 300 }: ScatterContactShadowProps): null => {
  useScatterPart(
    'ScatterContactShadow',
    { contactShadowOpacity: opacity, contactShadowRadius: radius, contactShadowDistanceMeters: distanceMeters },
    { contactShadowOpacity: 0, contactShadowRadius: 1, contactShadowDistanceMeters: 300 },
  )

  return null
}

/** The props of `<ScatterWindSway>`. */
export interface ScatterWindSwayProps {
  /** How far the objects lean downwind at most, in degrees, from 0 to 15. Default: 3. */
  degrees?: number
  /** The compass direction the wind blows towards, in degrees (0 north, 90 east). Default: 90. */
  directionDegrees?: number
  /** How often the objects sway, in hertz. Default: 0.4. */
  frequencyHertz?: number
}

/**
 * Sways the enclosing `<Scatter>`'s objects in gusts that roll downwind (a vertex shear, so the bases stay put).
 * On while mounted; while swaying objects are drawn the earth renders every frame.
 * @example
 * import { Scatter, ScatterWindSway } from '@earthkit/scatter/react'
 * import { ConeGeometry } from 'three'
 *
 * const treeGeometry = new ConeGeometry(2, 8, 6).translate(0, 4, 0)
 *
 * export const Woods = () => (
 *   <Scatter name="trees" geometry={treeGeometry}>
 *     <ScatterWindSway degrees={3} directionDegrees={60} />
 *   </Scatter>
 * )
 */
export const ScatterWindSway = ({ degrees = 3, directionDegrees = 90, frequencyHertz = 0.4 }: ScatterWindSwayProps): null => {
  useScatterPart(
    'ScatterWindSway',
    { windSwayDegrees: degrees, windDirectionDegrees: directionDegrees, windSwayFrequencyHertz: frequencyHertz },
    { windSwayDegrees: 0, windDirectionDegrees: 90, windSwayFrequencyHertz: 0.4 },
  )

  return null
}
