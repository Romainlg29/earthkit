import type { CloudFlash, Clouds } from '@earthkit/clouds'
import type { Earth } from '@earthkit/globe'
import type { EarthPlugin } from '@earthkit/globe/plugin'
import { Vector3 } from 'three'

/** How high in the layer a flash lights it, as a share of its thickness: a storm's negative charge, about a third up. */
const FLASH_HEIGHT_SHARE = 0.35
/** How high over the clouds' base a flash is with no layer to light, metres. */
const HEIGHT_WITHOUT_CLOUDS_METERS = 1000
/** How far over the clouds' base a layer must reach to be the storm's, metres. */
const INSIDE_BASE_METERS = 50
/** Lightning's light on cloud a kilometre away, against white on screen: chosen by eye, so that some two kilometres of cloud flare. */
const ILLUMINANCE_AT_ONE_KILOMETER = 150

/** How many frames apart the layers are looked for, unless a plugin came or went: listing the plugins allocates. */
const FRAMES_BETWEEN_LOOKS = 30

/** By shape rather than class, so that lightning without clouds does not bundle them. Not a layer of placed storms: these flashes are around the camera. */
const isCloudLayer = (plugin: EarthPlugin): plugin is Clouds => 'createFlash' in plugin && !('createStorm' in plugin)

/**
 * A `Lightning` effect's light inside the volumetric clouds: one `CloudFlash` in each installed `Clouds` layer that holds the
 * storm's base.
 *
 * @internal
 */
export class LightningGlow {
  protected readonly flashes = new Map<Clouds, CloudFlash>()
  /** Where the last flash was: a layer found while it shows lights up there. */
  protected readonly position = new Vector3()
  protected framesUntilLook = 0
  protected pluginCount = 0

  /** Finds the layers to light: before the first flash, as a layer's first compiles its clouds again. @hot */
  follow(earth: Earth, cloudBaseMeters: number): void {
    if (this.framesUntilLook-- > 0 && earth.plugins.size === this.pluginCount) return

    this.framesUntilLook = FRAMES_BETWEEN_LOOKS
    this.pluginCount = earth.plugins.size
    for (const plugin of earth.plugins) {
      if (!isCloudLayer(plugin) || this.flashes.has(plugin) || !holds(plugin, cloudBaseMeters)) continue

      const flash = plugin.createFlash()

      flash.position.copy(this.position)
      this.flashes.set(plugin, flash)
    }

    for (const layer of this.flashes.keys()) {
      if (earth.plugins.has(layer) && holds(layer, cloudBaseMeters)) continue

      this.flashes.get(layer)!.dispose()
      this.flashes.delete(layer)
    }
  }

  /** How high the next flash is, metres above the ellipsoid. */
  heightMeters(cloudBaseMeters: number): number {
    for (const { state } of this.flashes.keys()) return state.altitudeMeters + FLASH_HEIGHT_SHARE * state.thicknessMeters

    return cloudBaseMeters + HEIGHT_WITHOUT_CLOUDS_METERS
  }

  /** Whether a layer draws the volume the flashes light. */
  get isSeen(): boolean {
    for (const layer of this.flashes.keys()) if (layer.inspect().volume === 'on') return true

    return false
  }

  place(position: Vector3): void {
    this.position.copy(position)
    for (const flash of this.flashes.values()) flash.position.copy(position)
  }

  /** Lights the clouds this bright, against white on screen at this exposure. @hot */
  show(brightness: number, color: readonly [number, number, number], exposure: number): void {
    const strength = (brightness * ILLUMINANCE_AT_ONE_KILOMETER) / Math.max(exposure, 1e-9)

    for (const flash of this.flashes.values()) flash.illuminance.set(color[0], color[1], color[2]).multiplyScalar(strength)
  }

  dispose(): void {
    for (const flash of this.flashes.values()) flash.dispose()

    this.flashes.clear()
    this.framesUntilLook = 0
  }
}

const holds = ({ state }: Clouds, cloudBaseMeters: number): boolean => {
  const insideMeters = cloudBaseMeters + INSIDE_BASE_METERS

  return state.cloudType !== 'cirrus' && state.altitudeMeters <= insideMeters && insideMeters <= state.altitudeMeters + state.thicknessMeters
}
