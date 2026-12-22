import { Vector3, type Object3D } from 'three'
import { float, normalize, positionWorld, uniform } from 'three/tsl'
import type { Node } from 'three/webgpu'

import type { TerrainShadingRegistry } from '../../plugins/terrainShadings.js'
import { terrainFlatMorph } from '../../tiles/FlatMapPlugin.js'
import { nightLayersEmissionNode } from '../../tiles/wrapOverlaysNodeMaterial.js'
import type { Imagery } from '../Imagery.js'
import { nightShareNode } from '../nightLight.js'

/** The shading's name, and its order: under every plugin's, so a sea or a meadow above it still sees the lights. */
const SHADING_NAME = 'earthkit:night-lights'
const SHADING_ORDER = -1000

/** What the night lights read of the earth. */
export interface NightLightsOptions {
  shadings: TerrainShadingRegistry
  imagery: ReadonlySet<Imagery>
  earth: Object3D
}

/**
 * The imagery layers shown as lights at night (`Imagery.nightLights`): a terrain shading adding them to the ground's own
 * light, registered while a layer asks for it, so a map without one pays nothing.
 *
 * @internal
 */
export class NightLights {
  /** Towards the sun in the world's axes; zero without an atmosphere. */
  protected readonly sunDirection = uniform(new Vector3())
  /** The Earth's centre in the world. */
  protected readonly center = uniform(new Vector3())
  protected remove: (() => void) | null = null

  constructor(protected readonly options: NightLightsOptions) {}

  /** Takes the sun's direction in ECEF, or null without an atmosphere (then there is no night). @hot */
  update(sunDirection: Vector3 | null): void {
    const { imagery, earth } = this.options

    let shown = false

    for (const layer of imagery) shown ||= layer.nightLights !== null

    if (shown !== (this.remove !== null)) this.setShown(shown)

    if (!shown) return

    this.center.value.setFromMatrixPosition(earth.matrixWorld)
    if (sunDirection === null) this.sunDirection.value.set(0, 0, 0)
    else this.sunDirection.value.copy(sunDirection).transformDirection(earth.matrixWorld)
  }

  protected setShown(shown: boolean): void {
    this.remove?.()
    this.remove = shown
      ? this.options.shadings.register({ name: SHADING_NAME, order: SHADING_ORDER, shade: ({ emissive }) => ({ emissive: this.emission(emissive) }) })
      : null
  }

  /** The ground's own light and the night layers', where night has fallen. */
  protected emission(emissive: Node<'vec3'>): Node<'vec3'> {
    const sun = this.sunDirection
    // Without an atmosphere (a zero sun) no light comes on, as nothing darkens.
    const night = nightShareNode(normalize(positionWorld.sub(this.center)).dot(sun) as unknown as Node<'float'>).mul(
      sun.dot(sun).greaterThan(0.5).select(float(1), float(0)),
    )
    const onGlobe = float(1).sub(terrainFlatMorph)

    return emissive.add(nightLayersEmissionNode(night.mul(onGlobe) as unknown as Node<'float'>)) as unknown as Node<'vec3'>
  }
}
