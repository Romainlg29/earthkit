import { Vector3 } from 'three'

import { nightShareAt } from '../../core/nightLight.js'
import type { ExtrusionMaterials, ExtrusionMeshUserData } from './extrusionMaterial.js'
import type { ExtrusionTile } from './extrusionTiles.js'
import { WindowLightNodes, type WindowLights } from './windowLights.js'

const tileCenter = new Vector3()

/**
 * The windows of a map style's 3D buildings: lights them in the buildings' materials, by how far night has fallen over
 * each tile. Buildings whose windows were never lit build no node of them.
 *
 * @internal
 */
export class BuildingWindows {
  protected lightsValue: Readonly<WindowLights> | null = null
  protected nodes: WindowLightNodes | null = null

  constructor(protected readonly requestFrame: () => void) {}

  /** The lights in effect, or null for dark windows. */
  get lights(): Readonly<WindowLights> | null {
    return this.lightsValue
  }

  set lights(lights: Readonly<WindowLights> | null) {
    this.lightsValue = lights
    if (lights !== null) {
      this.nodes ??= new WindowLightNodes()
      this.nodes.apply(lights)
    }

    this.requestFrame()
  }

  /** Before a frame's draw. @hot */
  update(materials: ExtrusionMaterials, tiles: Iterable<ExtrusionTile>, sunDirection: Vector3 | null): void {
    const emission = this.lightsValue === null ? null : this.nodes!.emission

    if (materials.opaque.emissiveNode !== emission) {
      materials.opaque.emissiveNode = emission
      materials.opaque.needsUpdate = true
      materials.translucent.emissiveNode = emission
      materials.translucent.needsUpdate = true
    }

    if (emission === null) return

    for (const tile of tiles) {
      if (!tile.drawn || tile.buildings === null) continue

      const night = sunDirection === null ? 0 : nightShareAt(tileCenter.setFromMatrixPosition(tile.buildings.group.matrix), sunDirection)

      for (const layer of tile.buildings.layers) (layer.color.userData as ExtrusionMeshUserData).extrusionNight = night
    }
  }
}
