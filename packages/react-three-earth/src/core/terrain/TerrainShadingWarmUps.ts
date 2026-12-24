import { BufferAttribute, BufferGeometry, InterleavedBuffer, InterleavedBufferAttribute, Matrix4, Mesh, type Material, type Object3D, type Scene } from 'three'

import type { EarthTilesRenderer } from '../../tiles/EarthTilesRenderer.js'
import { padLayerAttributes, type ImageOverlayPlugin } from '../../tiles/ImageOverlayPlugin.js'
import { cloneRecomposedTerrainMaterial } from '../../tiles/terrainMaterialSlots.js'
import { detachOverlayTextures, setOverlayShaderLayers } from '../../tiles/wrapOverlaysNodeMaterial.js'
import { compileInBackground } from '../backgroundCompilation.js'

/** A change of terrain shadings compiling before the swap (`TerrainShadingWarmUps.start`). */
interface ShadingWarmUp {
  meshes: Mesh[]
  /** Pipelines not compiled yet. */
  waiting: number
  /** Every pipeline compiled: the next `update` swaps the shadings in. */
  ready: boolean
  startMilliseconds: number
  /** The imagery layer count it compiles for, or 0 when none waits. */
  shaderLayers: number
}

/** How long a change of shadings waits for its shaders before it swaps in regardless (and compiles at once). */
const SHADING_WARM_UP_LIMIT_MILLISECONDS = 10_000

/** The parts of a `Terrain` its shading warm-ups read and call. */
export interface TerrainShadingWarmUpsOptions {
  tiles: EarthTilesRenderer
  overlays: ImageOverlayPlugin
  /** The terrain's `recomposeTiles`, so a subclass override runs at the swap. */
  recomposeTiles: () => void
  /** The terrain's `requestRender`. */
  requestRender: () => void
}

/**
 * The terrain's shading changes compiling in the background before the tiles take them (`Terrain.setTerrainShadings`).
 *
 * @internal
 */
export class TerrainShadingWarmUps {
  /** The change compiling now, or null. */
  current: ShadingWarmUp | null = null
  /** Warm-up meshes kept one frame after the swap, so that their pipelines stay in use until the tiles take them over. */
  retired: ShadingWarmUp | null = null

  constructor(protected readonly options: TerrainShadingWarmUpsOptions) {}

  /** True while a change compiles or its meshes wait to go: `update` has work. */
  get pending(): boolean {
    return this.current !== null || this.retired !== null
  }

  /**
   * Compiles the loaded tiles' shaders for the current shadings in the background, then swaps them in (`update`): one
   * zero-scale mesh per distinct shader, on a tile's geometry, in the tiles' group (so the same pass and pipeline state),
   * drawing nothing. A tile that composes its material meanwhile takes the new shadings at once; one that shares a
   * shader still compiling skips its draws until it is ready. A newer change replaces the warm-up.
   */
  start(): void {
    const { tiles, overlays } = this.options

    this.dispose(this.current)
    // A larger imagery layer count waiting for its shader (`ImageOverlayPlugin.onShaderLayersWanted`) compiles with it.
    const shaderLayers = overlays.pendingShaderLayers
    const warmUp: ShadingWarmUp = { meshes: [], waiting: 0, ready: false, startMilliseconds: performance.now(), shaderLayers }
    const seen = new Set<string>()

    // The visible tiles only: they take the new pipelines over at the swap, before the stand-ins go. A cached tile out of
    // view would lose its pipeline with them, and compile when it shows again.
    for (const tile of tiles.visibleTiles as Set<{ engineData?: { scene?: Object3D | null } }>) {
      tile.engineData?.scene?.traverse(object => this.addStandIn(object, warmUp, seen))
    }

    if (warmUp.meshes.length === 0) return this.swap()

    this.current = warmUp
    tiles.group.add(...warmUp.meshes)
    this.options.requestRender()
  }

  dispose(warmUp: ShadingWarmUp | null): void {
    if (warmUp === null) return

    for (const mesh of warmUp.meshes) {
      mesh.removeFromParent()
      mesh.geometry.dispose()
      ;(mesh.material as Material).dispose()
    }

    if (this.current === warmUp) this.current = null

    if (this.retired === warmUp) this.retired = null
  }

  /** Disposes the warm-up compiling now and the one retired, for good (`Terrain.dispose`). */
  disposeAll(): void {
    this.dispose(this.current)
    this.dispose(this.retired)
  }

  /** Swaps in the shadings whose shaders finished compiling (`start`), outside the render. */
  update(): void {
    this.dispose(this.retired)
    const warmUp = this.current

    if (warmUp === null) return

    // A compile that never reports (a failed one), or tiles hidden (nothing draws): swap anyway, at once, as before.
    const overdue = performance.now() - warmUp.startMilliseconds > SHADING_WARM_UP_LIMIT_MILLISECONDS || !isShown(this.options.tiles.group)

    if (!warmUp.ready && !overdue) return

    this.current = null
    this.retired = warmUp
    this.swap()
  }

  /** The tiles take the shaders a warm-up compiled: the current shadings, and the imagery layer count it waited for. */
  swap(): void {
    this.options.overlays.takeWantedShaderLayers()
    this.options.recomposeTiles()
  }

  /** A stand-in mesh for a tile mesh's new shader, unless one with the same shader and pipeline state is there already. */
  protected addStandIn(object: Object3D, warmUp: ShadingWarmUp, seen: Set<string>): void {
    if (!(object instanceof Mesh) || Array.isArray(object.material)) return

    const material = cloneRecomposedTerrainMaterial(object.material as Material)

    if (material === null) return

    if (warmUp.shaderLayers > 0) setOverlayShaderLayers(material, warmUp.shaderLayers)

    const geometry = warmUpGeometry(object.geometry as BufferGeometry, warmUp.shaderLayers)
    const key = warmUpKey(material, geometry)

    if (seen.has(key)) {
      geometry.dispose()

      return void material.dispose()
    }

    seen.add(key)
    detachOverlayTextures(material)
    const mesh = new Mesh(geometry, material)

    mesh.matrixAutoUpdate = false
    mesh.matrixWorldAutoUpdate = false
    mesh.matrixWorld.copy(ZERO_SCALE)
    mesh.frustumCulled = false
    mesh.raycast = () => {}
    warmUp.waiting++
    compileInBackground(material, {
      onReady: () => {
        if (--warmUp.waiting === 0) warmUp.ready = true

        this.options.requestRender()
      },
    })
    warmUp.meshes.push(mesh)
  }
}

/**
 * Three vertices of a tile's geometry, with its attributes' layout (what the pipeline depends on): the warm-up mesh keeps
 * no reference to a tile that may unload meanwhile. Attributes that share an interleaved buffer share one in the copy.
 */
const warmUpGeometry = (geometry: BufferGeometry, layerCount: number): BufferGeometry => {
  const copy = new BufferGeometry()
  const buffers = new Map<InterleavedBuffer, InterleavedBuffer>()
  let ownLayers = 0

  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    // The layer UVs are packed into one buffer: packed again below, as the tiles' are.
    if (name.startsWith('layer_uv_')) {
      ownLayers++
      continue
    }

    copy.setAttribute(name, attribute instanceof BufferAttribute ? firstVertices(attribute) : firstInterleavedVertices(attribute, buffers))
  }

  // The layer UVs the tiles will have once they take the layer count (`ImageOverlayPlugin.takeWantedShaderLayers`).
  padLayerAttributes(copy, Math.max(layerCount, ownLayers))

  return copy
}

const firstVertices = (attribute: BufferAttribute): BufferAttribute =>
  new BufferAttribute(attribute.array.slice(0, attribute.itemSize * 3), attribute.itemSize, attribute.normalized)

/** An interleaved attribute on a copy of its buffer's first vertices, made once per buffer (`buffers`). */
const firstInterleavedVertices = (attribute: InterleavedBufferAttribute, buffers: Map<InterleavedBuffer, InterleavedBuffer>): InterleavedBufferAttribute => {
  const source = attribute.data
  let buffer = buffers.get(source)

  if (buffer === undefined) {
    buffer = new InterleavedBuffer(source.array.slice(0, source.stride * 3), source.stride)
    buffers.set(source, buffer)
  }

  return new InterleavedBufferAttribute(buffer, attribute.itemSize, attribute.offset, attribute.normalized)
}

/**
 * What tells two stand-ins' builds and pipelines apart beyond the program key: the geometry's attributes (a raster DEM
 * tile carries its elevation as one) and the material's pipeline state.
 */
const warmUpKey = (material: Material, geometry: BufferGeometry): string => {
  const attributes = Object.entries(geometry.attributes)
    .map(([name, attribute]) => `${name}${attribute.itemSize}${attribute.normalized ? 'n' : ''}`)
    .sort()
  const { transparent, side, depthWrite, depthTest, blending, wireframe } = material as Material & { wireframe?: boolean }

  return `${(material as Material & { customProgramCacheKey(): string }).customProgramCacheKey()}|${attributes.join(',')}|${transparent}${side}${depthWrite}${depthTest}${blending}${wireframe === true}`
}

/** Whether an object draws: it and its ancestors visible, under a scene (a terrain taken off the earth is not). */
const isShown = (object: Object3D): boolean => {
  let current: Object3D | null = object
  let root: Object3D = object

  while (current !== null) {
    if (!current.visible) return false

    root = current
    current = current.parent
  }

  return Boolean((root as Scene).isScene)
}

/** Collapses a warm-up mesh to a point: it compiles and binds like a tile, and covers no pixel. */
const ZERO_SCALE = new Matrix4().makeScale(0, 0, 0)
