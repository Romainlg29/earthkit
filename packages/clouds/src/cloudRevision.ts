import type { Texture } from 'three'
import type { CloudShading } from './cloudShading.js'
import type { CloudState } from './cloudSettings.js'
import { WGS84_EQUATORIAL_RADIUS_METERS } from './shell.js'

/**
 * How far the wind carries the clouds before their shadow and reflection are drawn again, metres: a sixteenth of the sun
 * shadow map's smallest texel. A breeze of 10 m/s then draws them 5 times a second instead of 60.
 */
const REDRAW_DRIFT_METERS = 2
/** How much of the fade to the flat map redraws them. */
const REDRAW_FADE = 1 / 255

/**
 * Counts the changes of the clouds that their sun shadow and their reflection show (`SunShadowDefinition.revision`): the
 * settings, the coverage map, the volume (its range, 0 while off), the fade to the flat map and the wind's drift. The sun and the air are the maps' own.
 *
 * @internal
 */
export class CloudRevision {
  value = 0
  protected state: CloudState | null = null
  protected map: Texture | null = null
  protected mapWeight = Number.NaN
  protected visibility = Number.NaN
  protected volumeRange = Number.NaN
  protected windAngleRadians = Number.NaN

  /** Call once per frame, after the uniforms moved. @hot */
  follow(shading: CloudShading, state: CloudState, windAngleRadians: number): void {
    const map = shading.coverageTexture.value
    const mapWeight = shading.mapWeight.value
    const visibility = shading.shadowVisibility.value
    const volumeRange = shading.volumeRangeKilometers.value
    // Not `>=`: NaN, before the first frame, counts as a change.
    const moved = !(Math.abs(windAngleRadians - this.windAngleRadians) * WGS84_EQUATORIAL_RADIUS_METERS < REDRAW_DRIFT_METERS)
    const faded = !(Math.abs(visibility - this.visibility) < REDRAW_FADE) || (visibility === 0) !== (this.visibility === 0)

    const switched = map !== this.map || mapWeight !== this.mapWeight || volumeRange !== this.volumeRange

    if (!moved && !faded && !switched && state === this.state) return

    this.value++
    this.state = state
    this.map = map
    this.mapWeight = mapWeight
    this.visibility = visibility
    this.volumeRange = volumeRange
    this.windAngleRadians = windAngleRadians
  }
}
