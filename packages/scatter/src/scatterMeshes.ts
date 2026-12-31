import { BufferGeometry, InstancedBufferAttribute, InstancedMesh } from 'three'

import { scatterAttributeName } from './attributeName.js'
import { AXES_STRIDE } from './cullingShared.js'
import type { CullingHandle, CullingPool } from './gpuCulling.js'
import type { PlacementResult } from './placementTask.js'
import { packObjectAxes } from './packedAxes.js'
import { cullingLayout, poolGeometry } from './scatterLevels.js'
import { GROUND_ATTRIBUTE, GROUND_OFFSET_ATTRIBUTE, IMPOSTOR_AXES_ATTRIBUTE, INSTANCE_ATTRIBUTE } from './scatterMaterials.js'
import { ScatterPlacing } from './scatterPlacing.js'
import { groupInverse } from './scatterSurface.js'
import type { ScatterLevel, ScatterTileEvent, TileScatter, VariantMesh } from './scatterTypes.js'

/** Which variant of a tile, and its run of objects in the worker's arrays. */
interface VariantRange {
  variant: number
  start: number
  count: number
}

/** A variant's run of objects, and whether it is the tile's only variant (then its arrays are used as they are). */
interface VariantSlicing {
  whole: boolean
  start: number
  count: number
}

/** What one variant of a placed tile is built from, and the meshes made so far. */
interface VariantBuild {
  result: PlacementResult
  state: TileScatter
  variant: number
  slicing: VariantSlicing
  attributeNames: string[]
  levels: readonly ScatterLevel[]
  levelCount: number
  variantMesh: VariantMesh
  variantName: string
  /** The matrices every level's mesh draws from: the variant's own, or its pool's. */
  matrices: InstancedBufferAttribute | null
}

/** A variant's values, `size` each, out of the worker's array for the whole tile: a view, for what is copied next. */
const view = (array: Float32Array, size: number, { start, count }: VariantSlicing): Float32Array => array.subarray(start * size, (start + count) * size)

/** The same as arrays of its own, for what is kept or uploaded (a view would keep, and upload, the whole tile's). */
const part = <Values extends Float32Array>(array: Values, size: number, { whole, start, count }: VariantSlicing): Values =>
  whole ? array : (array.slice(start * size, (start + count) * size) as Values)

/**
 * Points a variant's meshes at its pool's new buffers. Outside the method that builds them: it lives as long as the tile,
 * and a closure there would keep the worker's arrays with it.
 */
const rebindTo =
  (pool: CullingPool, variantMesh: VariantMesh) =>
  (handle: CullingHandle): void => {
    variantMesh.instances = pool.instancesOf(handle)
    variantMesh.axes = pool.axesOf(handle)
    for (const [levelIndex, { mesh, level }] of variantMesh.levels.entries()) {
      // Its render objects dropped first: a pipeline that bound the old matrices at build time (three's
      // per-object instancing, with many attributes) would keep drawing from them. They rebuild from the cache.
      mesh.dispatchEvent({ type: 'dispose' })
      mesh.geometry = poolGeometry(pool, handle, level, levelIndex)
      mesh.instanceMatrix = pool.matrices
    }
  }

/**
 * Internal: a scatter's placed tiles: the instanced meshes made from each tile's objects (drawing from the GPU culling's
 * pools when it is on), moved with the exaggeration, and let go with their tile.
 * @internal
 */
export abstract class ScatterMeshes extends ScatterPlacing {
  /** Makes a placed tile's instanced meshes, one per variant holding objects, from the worker's arrays. */
  protected receive(result: PlacementResult, state: TileScatter): void {
    // A tile let go meanwhile (a listener changing the settings while others are placed) is not built.
    if (this.tiles.get(state.tile) !== state) return

    state.densityGrid = null
    state.propertyGrids = null
    state.instanceCount = result.ranks.length
    state.maximumScale = result.maximumScale
    state.maximumHeightOffsetMeters = result.maximumHeightOffsetMeters
    state.exaggeration = result.exaggeration
    state.placement = this.placements++
    state.meshes = []
    const attributeNames = Object.keys(this.settingsValue.attributes)
    const counts = result.variantCounts ?? new Uint32Array([result.ranks.length])
    let first = 0

    for (let variant = 0; variant < counts.length && variant < this.geometries.length; variant++) {
      const count = counts[variant]!
      const start = first

      first += count
      if (count === 0) continue

      const build = this.variantBuild(result, state, attributeNames, { variant, start, count })

      if (this.culling === null) this.buildPlainVariant(build)
      else this.buildCulledVariant(build)

      state.meshes.push(build.variantMesh)
    }

    this.announcePlaced(state)
  }

  /** The arrays and names one variant of a placed tile is built from. */
  protected variantBuild(result: PlacementResult, state: TileScatter, attributeNames: string[], range: VariantRange): VariantBuild {
    const { variant, start, count } = range
    const whole = count === result.ranks.length
    const slicing: VariantSlicing = { whole, start, count }

    // Contact shadows only while on, so that off they cost no mesh at all.
    const levels = this.settingsValue.contactShadowOpacity > 0 ? [...this.levels[variant]!, this.shadowLevels[variant]!] : this.levels[variant]!

    return {
      result,
      state,
      variant,
      slicing,
      attributeNames,
      levels,
      levelCount: this.levels[variant]!.length,
      variantMesh: {
        levels: [],
        lifts: part(result.lifts, 3, slicing),
        ranks: part(result.ranks, 1, slicing),
        instances: view(result.instances, 4, slicing),
        axes: view(result.matrices, 16, slicing),
        axesStride: 16,
        culling: null,
      },
      variantName: this.geometries.length === 1 ? `${this.name} tile` : `${this.name} tile, variant ${variant}`,
      matrices: null,
    }
  }

  /** Builds a variant's meshes into its pool: they draw the objects the culling packs into its range, indirectly. */
  protected buildCulledVariant(build: VariantBuild): void {
    const { result, slicing, levels, variantMesh } = build
    const pool = this.culling!.pool(build.variant, cullingLayout(levels, build.attributeNames))
    const shadow = levels.some(level => level.contactShadow === true)
    const handle = pool.add(
      slicing.count,
      {
        instances: variantMesh.instances,
        matrices: variantMesh.axes,
        attributes: view(result.attributes, build.attributeNames.length, slicing),
        grounds: shadow ? view(result.grounds, 4, slicing) : null,
        groundOffsets: shadow ? view(result.groundOffsets, 4, slicing) : null,
      },
      rebindTo(pool, variantMesh),
    )

    variantMesh.culling = handle
    // From here on the pool's copy is the only one: the worker's arrays go.
    variantMesh.instances = pool.instancesOf(handle)
    variantMesh.axes = pool.axesOf(handle)
    variantMesh.axesStride = AXES_STRIDE
    build.matrices = pool.matrices
    levels.forEach((level, levelIndex) => this.createMesh(build, level, levelIndex, poolGeometry(pool, handle, level, levelIndex)))
    this.culling!.version++
  }

  /** Builds a variant's meshes on its own per-object attributes, shared by every level of detail's mesh (uploaded once). */
  protected buildPlainVariant(build: VariantBuild): void {
    const { result, slicing, attributeNames, levels, variantMesh } = build
    const count = slicing.count
    const attributeValues = view(result.attributes, attributeNames.length, slicing)

    variantMesh.instances = part(result.instances, 4, slicing)
    variantMesh.axes = part(result.matrices, 16, slicing)
    const instances = new InstancedBufferAttribute(variantMesh.instances, 4)

    build.matrices = new InstancedBufferAttribute(variantMesh.axes, 16)
    const appAttributes = attributeNames.map((attributeName, index) => {
      const values = new Float32Array(count)

      for (let at = 0; at < count; at++) values[at] = attributeValues[at * attributeNames.length + index]!

      return [scatterAttributeName(attributeName), new InstancedBufferAttribute(values, 1)] as const
    })
    // An impostor faces the camera in the object's own frame: its axes per object, from the matrices.
    const impostorAxes = levels.some(level => level.impostor !== null) ? new InstancedBufferAttribute(packObjectAxes(variantMesh.axes), 4) : null

    levels.forEach((level, levelIndex) => {
      // A geometry per tile, sharing the object's attributes, for the tile's own per-instance attributes.
      const geometry = new BufferGeometry()

      geometry.setIndex(level.geometry.index)
      for (const [attributeName, value] of Object.entries(level.geometry.attributes)) geometry.setAttribute(attributeName, value)

      geometry.setAttribute(INSTANCE_ATTRIBUTE, instances)
      for (const [attributeName, value] of appAttributes) geometry.setAttribute(attributeName, value)

      if (level.contactShadow === true) {
        geometry.setAttribute(GROUND_ATTRIBUTE, new InstancedBufferAttribute(part(result.grounds, 4, slicing), 4))
        geometry.setAttribute(GROUND_OFFSET_ATTRIBUTE, new InstancedBufferAttribute(part(result.groundOffsets, 4, slicing), 4))
      }

      if (level.impostor !== null && impostorAxes !== null) geometry.setAttribute(IMPOSTOR_AXES_ATTRIBUTE, impostorAxes)

      this.createMesh(build, level, levelIndex, geometry)
    })
  }

  /** Makes one level's instanced mesh of a variant, empty, then given the worker's matrices (the constructor would fill a buffer of its own). */
  protected createMesh(build: VariantBuild, level: ScatterLevel, levelIndex: number, geometry: BufferGeometry): void {
    const { variantName } = build
    const mesh = new InstancedMesh(geometry, level.material, 0)

    mesh.instanceMatrix = build.matrices!
    mesh.count = 0
    mesh.visible = false
    mesh.matrixAutoUpdate = false
    mesh.matrix.multiplyMatrices(groupInverse, build.state.terrainMesh.matrixWorld)
    mesh.matrixWorldNeedsUpdate = true
    // Culled with its terrain tile, which is visible only in view: objects grown with distance would outgrow a bounding sphere.
    mesh.frustumCulled = false
    // Never in the way of a raycast through the terrain (controls, `unproject`).
    mesh.raycast = () => {}
    if (level.contactShadow === true) mesh.name = `${variantName}, contact shadow`
    else mesh.name = build.levelCount === 1 ? variantName : `${variantName}, level ${levelIndex}`

    build.variantMesh.levels.push({ mesh, level })
    this.group.add(mesh)
  }

  /** Lifts a tile just placed to the exaggeration now, and tells its avoiders and the app it is placed. */
  protected announcePlaced(state: TileScatter): void {
    // The exaggeration may have changed while the worker placed it.
    const exaggeration = state.surface ? 1 : (this.terrain?.exaggeration ?? 1)

    if (state.exaggeration !== exaggeration) this.liftInstances(state, exaggeration)

    for (const avoider of this.avoidedBy) avoider.avoidedTilePlaced(this, state.tile, state.placement)

    if (this.tilePlacedListeners.size > 0) {
      const event: ScatterTileEvent = { tile: state.tile, objectCount: state.instanceCount }

      for (const listener of this.tilePlacedListeners) listener(event)
    }
  }

  /** Moves a tile's objects to the terrain's new exaggeration: each by its height times the change. */
  protected liftInstances(state: TileScatter, exaggeration: number): void {
    if (state.meshes === null) return

    const change = exaggeration - state.exaggeration

    state.exaggeration = exaggeration
    for (const { levels, lifts, instances, axes, culling } of state.meshes) {
      for (let index = 0; index < lifts.length / 3; index++) {
        for (let axis = 0; axis < 3; axis++) {
          const offset = lifts[index * 3 + axis]! * change

          instances[index * 4 + axis]! += offset
          // Culled, an object's origin is in its instance alone.
          if (culling === null) axes[index * 16 + 12 + axis]! += offset
        }
      }

      if (culling !== null) {
        culling.pool.updateInstances(culling)
        this.culling!.version++
        continue
      }

      // Every level shares these two attributes.
      const mesh = levels[0]!.mesh

      mesh.instanceMatrix.needsUpdate = true
      mesh.geometry.getAttribute(INSTANCE_ATTRIBUTE).needsUpdate = true
    }
  }

  protected disposeTile(tile: object): void {
    const state = this.tiles.get(tile)

    if (state === undefined) return

    this.tiles.delete(tile)
    if (state.requestId !== null) this.requests.delete(state.requestId)

    if (state.meshes !== null && this.tileRemovedListeners.size > 0) {
      const event: ScatterTileEvent = { tile, objectCount: state.instanceCount }

      for (const listener of this.tileRemovedListeners) listener(event)
    }

    if (state.meshes === null) return

    // The tile's own: its instance attribute and the app's numbers, not the object's attributes.
    const shared = new Set([...this.levels.flat(), ...this.shadowLevels].flatMap(level => Object.values(level.geometry.attributes)))
    const freed = new Set<unknown>()

    for (const variantMesh of state.meshes) {
      if (variantMesh.culling === null) this.freeVariantMesh(variantMesh, shared, freed)
      else this.releaseCulledMesh(variantMesh)
    }
  }

  /** Lets a culled variant's range go: the pool's buffers stay, for the other tiles. */
  protected releaseCulledMesh({ levels, culling }: VariantMesh): void {
    culling!.pool.release(culling!)
    if (this.culling !== null) this.culling.version++

    for (const { mesh } of levels) {
      this.group.remove(mesh)
      mesh.dispatchEvent({ type: 'dispose' })
    }
  }

  /** Removes a variant's meshes and frees the tile's own buffers, once each. */
  protected freeVariantMesh({ levels }: VariantMesh, shared: Set<unknown>, freed: Set<unknown>): void {
    for (const { mesh } of levels) {
      this.group.remove(mesh)
      // The wrapper geometry is not disposed: that would free the object's attributes, which the other tiles (and the app)
      // share. Only the tile's own buffers are freed, once each; the wrapper is garbage collected.
      for (const value of Object.values(mesh.geometry.attributes)) {
        if (shared.has(value) || freed.has(value)) continue

        freed.add(value)
        ;(value as { dispose?: () => void }).dispose?.()
      }

      mesh.dispose()
    }
  }
}
