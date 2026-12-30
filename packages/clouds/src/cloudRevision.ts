import type { Texture } from 'three'
import type { CloudShading } from './cloudShading.js'
import type { CloudState } from './cloudSettings.js'

/**
 * How far the wind carries the clouds before their shadow and reflection are drawn again, metres: a sixteenth of the sun
 * shadow map's smallest texel. A breeze of 10 m/s then draws them 5 times a second instead of 60.
 */
const REDRAW_DRIFT_METERS = 2
/** How much what the app placed changes before then, kilometres. */
const REDRAW_CHANGE_KILOMETERS = 0.02
/** How much of the fade to the flat map redraws them. */
const REDRAW_FADE = 1 / 255

/**
 * Counts the changes of the clouds that their sun shadow and their reflection show (`SunShadowDefinition.revision`): the
 * settings, the coverage map, the volume's look (`volumeLookKilometers`, 0 while flat), the fade to the flat map and the wind's drift. The sun and the air are the maps' own.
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
  protected travelledMeters = Number.NaN
  protected placedChanges = 0

  /** Counts the bands or storms the app placed once they have changed by enough, given how far in all, kilometres. @hot */
  followPlaced(changes: number): void {
    if (changes - this.placedChanges <= REDRAW_CHANGE_KILOMETERS) return

    this.placedChanges = changes
    this.value++
  }

  /** Call once per frame, after the uniforms moved, with `CloudWind.travelledMeters`. @hot */
  follow(shading: CloudShading, state: CloudState, travelledMeters: number): void {
    const map = shading.coverageTexture.value
    const mapWeight = shading.mapWeight.value
    const visibility = shading.shadowVisibility.value
    const volumeRange = shading.volumeLookKilometers.value
    // Not `>=`: NaN, before the first frame, counts as a change.
    const moved = !(travelledMeters - this.travelledMeters < REDRAW_DRIFT_METERS)
    const faded = !(Math.abs(visibility - this.visibility) < REDRAW_FADE) || (visibility === 0) !== (this.visibility === 0)

    // The volume's reach counts by whether there is one: as it fades, the shadows and the sky layer need no redraw each frame.
    const switched = map !== this.map || mapWeight !== this.mapWeight || volumeRange > 0 !== this.volumeRange > 0

    if (!moved && !faded && !switched && state === this.state) return

    this.value++
    this.state = state
    this.map = map
    this.mapWeight = mapWeight
    this.visibility = visibility
    this.volumeRange = volumeRange
    this.travelledMeters = travelledMeters
  }
}
