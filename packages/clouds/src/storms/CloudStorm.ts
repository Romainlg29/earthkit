import { Vector3 } from 'three'

/**
 * One storm of a `StormClouds` layer, as it stands now: a tower, the anvil spread at its top and the rain under it. Make it
 * with `stormClouds.createStorm()` and set its fields whenever they change, then ask for a frame.
 *
 * @example
 * import { StormClouds } from '@earthkit/clouds'
 *
 * declare const stormClouds: StormClouds
 *
 * const storm = stormClouds.createStorm()
 *
 * storm.position.set(6_378_137, 0, 0)
 * storm.radiusMeters = 4000
 * storm.topMeters = 11_000
 * storm.anvilRadiusMeters = 25_000
 * storm.rain = 1
 */
export class CloudStorm {
  /** The point of the Earth it stands over, in the globe's world axes (Earth-centred, metres), at any height. It is not drawn until set. */
  readonly position = new Vector3()
  /** The tower's radius at its foot, which its flanking towers reach about two and a half times past. Default: 4500. */
  radiusMeters = 4500
  /** The tower's top above the ellipsoid: no higher than the layer's (`altitudeMeters` plus `thicknessMeters`). Default: 11 000. */
  topMeters = 11_000
  /** How much of the tower is left, 0 (none) to 1 (whole): in between, it is eaten from its edges in. Default: 1. */
  strength = 1
  /** The anvil's radius. Default: 0, no anvil. */
  anvilRadiusMeters = 0
  /** The anvil's top above the ellipsoid: a tower that rises past it overshoots. Default: 10 000. */
  anvilTopMeters = 10_000
  /** The anvil's thickness: up to twice as much where the tower flares into it, thinning to a third towards its rim. Default: 2000. */
  anvilThicknessMeters = 2000
  /** How far the anvil's middle has drifted from the tower, downwind aloft. Default: 0. */
  anvilDriftMeters = 0
  /** How hard it rains, 0 (dry) to 1 (as `showerVisibilityMeters` says, at the middle). Default: 0. */
  rain = 0
  /** How far downwind of the tower the rain falls, from a lower shoulder of cloud: 0 or more. Default: 0. */
  rainDriftMeters = 0
  /** The direction the wind aloft blows from, degrees clockwise from north: the anvil and the rain drift the other way. Default: 270. */
  windDirectionDegrees = 270
  /** How far the cloud's billows have risen: raise it with the updraft, and the tower boils. Default: 0. */
  billowRiseMeters = 0
  /** Where in the noise its billows are read, kilometres: each storm has its own. @internal */
  readonly seed: number
  protected readonly onDispose: (storm: CloudStorm) => void

  /** @internal */
  constructor(seed: number, onDispose: (storm: CloudStorm) => void) {
    this.seed = seed
    this.onDispose = onDispose
  }

  /** Takes the storm out of the sky. */
  dispose(): void {
    this.onDispose(this)
  }
}
