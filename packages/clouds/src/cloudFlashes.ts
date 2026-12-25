import { Vector3, Vector4 } from 'three'
import { dot, float, If, Loop, max, uniform, uniformArray, vec3, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'

import { CLOUD_ALBEDO, VOLUME_MEAN_DENSITY } from './cloudNodes.js'
import { CLOUD_ASYMMETRY } from './shell.js'

/** The most flashes that light a layer at once: past them, the brightest ones do. */
export const MOST_CLOUD_FLASHES = 4

/** How near a flash cloud is lit as its channel is long, kilometres: nearer, its light grows no more. */
const CHANNEL_REACH_KILOMETERS = 0.3
/** The share of the way from a flash that is cloud, the rest gaps, as in Aeronautic's storms (an estimate). */
const CLOUD_SHARE_OF_WAY = 0.5

/**
 * A light inside the volumetric clouds, as a flash of lightning: it lights the cloud around it, less the farther and the
 * thicker the cloud between. Make one with `clouds.createFlash()`, then set both fields each frame and keep frames coming.
 *
 * @example
 * import { Clouds } from '@earthkit/clouds'
 *
 * declare const clouds: Clouds
 *
 * const flash = clouds.createFlash()
 *
 * flash.position.set(6_380_137, 0, 0)
 * flash.illuminance.setScalar(100) // and back to 0 once the stroke is over
 */
export class CloudFlash {
  /** Where it flashes, in the globe's world axes (Earth-centred, metres). */
  readonly position = new Vector3()
  /**
   * The light it sheds one kilometre away through clear air, linear RGB in the atmosphere's units
   * (`Atmosphere.getSunAndSkyIlluminance`). 0, dark, at first.
   */
  readonly illuminance = new Vector3()
  protected readonly onDispose: (flash: CloudFlash) => void

  /** @internal */
  constructor(onDispose: (flash: CloudFlash) => void) {
    this.onDispose = onDispose
  }

  /** Stops lighting the clouds. */
  dispose(): void {
    this.onDispose(this)
  }
}

/**
 * The flashes of one cloud layer and their light in its volume, built into the shader from the first flash on.
 *
 * @internal
 */
export class CloudFlashes {
  protected readonly flashes = new Set<CloudFlash>()
  /** Each flash drawn: where, kilometres from the Earth's centre. */
  protected readonly positions = Array.from({ length: MOST_CLOUD_FLASHES }, () => new Vector4())
  protected readonly illuminances = Array.from({ length: MOST_CLOUD_FLASHES }, () => new Vector4())
  protected readonly positionNodes = uniformArray(this.positions, 'vec4')
  protected readonly illuminanceNodes = uniformArray(this.illuminances, 'vec4')
  protected readonly count = uniform(0, 'int')

  get size(): number {
    return this.flashes.size
  }

  create(): CloudFlash {
    const flash = new CloudFlash(disposed => this.flashes.delete(disposed))

    this.flashes.add(flash)

    return flash
  }

  /** Takes in the brightest flashes; 1 while they light the clouds, and once as they go dark, else 0. @hot */
  update(): number {
    const wasLit = this.count.value > 0
    let count = 0

    for (const flash of this.flashes) {
      const strength = brightness(flash.illuminance)

      if (strength <= 0) continue

      const slot = count < MOST_CLOUD_FLASHES ? count++ : this.faintest(strength)

      if (slot < 0) continue

      this.positions[slot]!.set(flash.position.x / 1000, flash.position.y / 1000, flash.position.z / 1000, 0)
      this.illuminances[slot]!.set(flash.illuminance.x, flash.illuminance.y, flash.illuminance.z, strength)
    }

    this.count.value = count

    return count > 0 || wasLit ? 1 : 0
  }

  /** The light the flashes scatter at a point (kilometres) of cloud whose column is as dense as `columnExtinction`, per kilometre. */
  light(point: Node<'vec3'>, columnExtinction: Node<'float'>): Node<'vec3'> {
    const light = vec3(0).toVar()

    If(this.count.greaterThan(0), () => {
      // Half of the diffuse depth's 3/4 (1 - g) per kilometre (`cloudDiffuseTransmittance`), at the clouds' mean density.
      const depthPerKilometer = columnExtinction.mul(VOLUME_MEAN_DENSITY * CLOUD_SHARE_OF_WAY * 0.75 * (1 - CLOUD_ASYMMETRY)).toConst()

      Loop(this.count, ({ i }) => {
        const apart = vec4(this.positionNodes.element(i) as unknown as Node<'vec4'>)
          .xyz.sub(point)
          .toConst()
        const squaredKilometers = max(dot(apart, apart), CHANNEL_REACH_KILOMETERS * CHANNEL_REACH_KILOMETERS).toConst()
        const transmittance = float(1).div(depthPerKilometer.mul(squaredKilometers.sqrt()).add(1))

        light.addAssign(vec4(this.illuminanceNodes.element(i) as unknown as Node<'vec4'>).xyz.mul(transmittance.div(squaredKilometers)))
      })
      light.mulAssign(CLOUD_ALBEDO / (4 * Math.PI))
    })

    return light as unknown as Node<'vec3'>
  }

  /** The slot of the faintest flash taken in, if fainter than `strength`; -1 otherwise. @hot */
  protected faintest(strength: number): number {
    let slot = -1
    let least = strength

    for (let index = 0; index < MOST_CLOUD_FLASHES; index++) {
      const held = this.illuminances[index]!.w

      if (held < least) {
        least = held
        slot = index
      }
    }

    return slot
  }
}

const brightness = ({ x, y, z }: Vector3): number => Math.max(x, y, z)
