import { Color, Vector2, Vector3, Vector4 } from 'three'
import { uniform } from 'three/tsl'
import type { UniformNode } from 'three/webgpu'

import { linearColor, type GrassSettings } from './grassSettings.js'

/** The lean of a blade per metre per second of wind, radians at the tip: a fresh breeze (10 m/s) bends it by about 50 degrees in a gust. */
const LEAN_PER_METER_PER_SECOND = 0.085

/**
 * Internal: what the grass's shaders read of its settings, so that a setting changes with no shader rebuild.
 * @internal
 */
export class GrassUniforms {
  readonly spacing: UniformNode<'float', number> = uniform(1)
  readonly distance: UniformNode<'float', number> = uniform(1)
  readonly meadowDistance: UniformNode<'float', number> = uniform(0)
  readonly meadowOpacity: UniformNode<'float', number> = uniform(0)
  readonly height: UniformNode<'float', number> = uniform(1)
  readonly heightVariation: UniformNode<'float', number> = uniform(0)
  readonly width: UniformNode<'float', number> = uniform(0.02)
  readonly root: UniformNode<'color', Color> = uniform(new Color())
  readonly tip: UniformNode<'color', Color> = uniform(new Color())
  readonly dry: UniformNode<'color', Color> = uniform(new Color())
  readonly dryness: UniformNode<'float', number> = uniform(0)
  /** The least and most slope (x, y, degrees) and elevation (z, w, metres). */
  readonly limits: UniformNode<'vec4', Vector4> = uniform(new Vector4())
  /** Downwind on the plane, unit (east, north), and the lean of a blade in the strongest gust, radians. */
  readonly wind: UniformNode<'vec3', Vector3> = uniform(new Vector3())
  /** The blades' flutter, radians. */
  readonly flutter: UniformNode<'float', number> = uniform(0)
  /** The field's seed (`grassFieldAt`). */
  readonly seed: UniformNode<'uint', number> = uniform(0, 'uint')
  /** The chunks' origin in cells of the finest level from the plane's anchor (`GrassChunks.originColumn`). */
  readonly origin: UniformNode<'vec2', Vector2> = uniform(new Vector2())
  /** The camera from the chunks' origin, metres east and north, and its height over the ground below it. */
  readonly camera: UniformNode<'vec3', Vector3> = uniform(new Vector3())
  /** The width of a pixel one metre away, metres. */
  readonly pixel: UniformNode<'float', number> = uniform(0.001)

  apply(settings: GrassSettings): void {
    const { slopeDegrees, elevationMeters, windSpeedMetersPerSecond } = settings
    const heading = (settings.windDirectionDegrees * Math.PI) / 180

    this.spacing.value = settings.spacingMeters
    this.distance.value = settings.distanceMeters
    this.meadowDistance.value = settings.meadowDistanceMeters
    this.meadowOpacity.value = settings.meadowDistanceMeters > 0 ? settings.meadowOpacity : 0
    this.height.value = settings.bladeHeightMeters
    this.heightVariation.value = settings.heightVariation
    this.width.value = settings.bladeWidthMeters
    this.dryness.value = settings.dryness
    linearColor(settings.rootColor, this.root)
    linearColor(settings.tipColor, this.tip)
    linearColor(settings.dryColor, this.dry)
    this.limits.value.set(slopeDegrees[0], slopeDegrees[1], elevationMeters[0], elevationMeters[1])
    this.wind.value.set(Math.sin(heading), Math.cos(heading), Math.min(windSpeedMetersPerSecond * LEAN_PER_METER_PER_SECOND, 1.2))
  }
}
