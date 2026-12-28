import type { Tile } from '3d-tiles-renderer'
import {
  BufferAttribute,
  DataTexture,
  FloatType,
  type BufferGeometry,
  type InterleavedBufferAttribute,
  type Material,
  type Mesh,
  type Object3D,
  type Texture,
} from 'three'
import type { Node, NodeMaterial } from 'three/webgpu'

import { compileAhead, isCompiling, whenFirstDrawn } from '../core/backgroundCompilation.js'
import { createStandInMesh, disposeStandInMesh, standInGeometry } from './standInMesh.js'
import { cloneDrawnTileMaterial } from './terrainMaterialSlots.js'
import { getUnfadedOutputNode, isFadeMaterial, setFadingOutput } from './wrapFadeNodeMaterial.js'
import { detachOverlayTextures } from './wrapOverlaysNodeMaterial.js'

/** The parts of a tiles renderer the warm-ups read and call. */
export interface FadeWarmUpTiles {
  readonly group: Object3D
  readonly visibleTiles: ReadonlySet<Tile>
  dispatchEvent(event: { type: string }): void
}

/** A mesh that keeps one fading shader compiled. */
interface StandIn {
  mesh: Mesh
  /** Whether the renderer has met it: before, nothing is known of its pipeline. */
  met: boolean
}

/** The most fading shaders kept compiled for one tiles renderer: past it, the oldest goes. */
const MAXIMUM_STAND_INS = 16

/**
 * Compiles the shaders tiles fade with before any tile fades: a shader first met in a swap of level of detail would
 * compile in that frame and block it. One zero-scale mesh per distinct shader stands beside the tiles, drawn with them on
 * every frame, so a change of lights or of render target compiles it again, in the background too.
 *
 * @internal
 */
export class FadeWarmUps {
  protected readonly standIns = new Map<string, StandIn>()
  /** Tiles on screen with a shader that has no stand-in yet. */
  protected readonly queued = new Set<Tile>()
  /** Whether `update` has stand-ins to make. */
  protected due = false

  constructor(protected readonly tiles: FadeWarmUpTiles) {}

  /** Whether tiles can fade now without compiling a shader. */
  get ready(): boolean {
    if (this.due) return false

    for (const { mesh, met } of this.standIns.values()) if (!met || isCompiling(mesh.material as Material)) return false

    return true
  }

  /** Follows a tile that shows. Returns whether every shader it fades with has a stand-in. */
  show(tile: Tile): boolean {
    let known = true

    forEachFadingShader(tile, (key, _mesh, _material) => {
      known &&= this.standIns.has(key)
    })

    if (known) return true

    this.queued.add(tile)
    this.requestUpdate()

    return false
  }

  hide(tile: Tile): void {
    this.queued.delete(tile)
  }

  /** Makes the stand-ins the tiles on screen miss, one per frame: three builds the shader's code in the frame that draws it first. */
  update(): void {
    if (!this.due) return

    this.due = false

    for (const tile of this.queued) {
      if (this.makeStandIns(tile)) this.queued.delete(tile)

      if (this.due) break
    }
  }

  /** Starts over after the tiles' shaders changed: the stand-ins of the old ones would hold on to what these read. */
  renew(): void {
    this.dispose()
    for (const tile of this.tiles.visibleTiles) this.queued.add(tile)

    if (this.queued.size > 0) this.requestUpdate()
  }

  dispose(): void {
    for (const { mesh } of this.standIns.values()) disposeStandInMesh(mesh)

    this.standIns.clear()
    this.queued.clear()
    this.due = false
  }

  /** Makes at most one stand-in, and asks for another `update` then. Returns whether the tile needs none any more. */
  protected makeStandIns(tile: Tile): boolean {
    let complete = true

    forEachFadingShader(tile, (key, mesh, material) => {
      if (this.standIns.has(key)) return

      complete = false
      // After the tiles' own shader, which the first picture waits for: the two would compete for the driver's compiler.
      if (this.due || !whenFirstDrawn(material, this.requestUpdate)) return

      this.addStandIn(key, mesh, material)
      this.requestUpdate()
    })

    return complete
  }

  protected addStandIn(key: string, tileMesh: Mesh, tileMaterial: NodeMaterial): void {
    if (this.standIns.size >= MAXIMUM_STAND_INS) {
      const [oldestKey, oldest] = this.standIns.entries().next().value!

      disposeStandInMesh(oldest.mesh)
      this.standIns.delete(oldestKey)
    }

    const material = cloneDrawnTileMaterial(tileMaterial, setFadingOutput)

    detachOverlayTextures(material)
    detachTextures(material)
    compileAhead(material)
    const mesh = createStandInMesh(standInGeometry(tileMesh.geometry, 0), material)
    const standIn: StandIn = { mesh, met: false }

    mesh.layers.mask = tileMesh.layers.mask
    mesh.receiveShadow = tileMesh.receiveShadow
    mesh.onAfterRender = (_renderer, scene) => {
      // Not a pass that draws the tiles with a material of its own.
      if (scene.overrideMaterial === null) standIn.met = true
    }
    this.standIns.set(key, standIn)
    this.tiles.group.add(mesh)
  }

  protected readonly requestUpdate = (): void => {
    this.due = true
    this.tiles.dispatchEvent({ type: 'needs-render' })
  }
}

/**
 * Calls back for each material a tile fades with, with a key of its shader. Meshes only: lines, instanced meshes (three
 * builds their count into the shader) and skinned ones compile their fade when they first fade.
 */
const forEachFadingShader = (tile: Tile, callback: (key: string, mesh: Mesh, material: NodeMaterial) => void): void => {
  const { engineData } = tile as { engineData?: { scene?: Object3D | null } }

  engineData?.scene?.traverse(object => {
    const mesh = object as Mesh & { isInstancedMesh?: boolean; isSkinnedMesh?: boolean; isBatchedMesh?: boolean }

    if (!mesh.isMesh || mesh.isInstancedMesh === true || mesh.isSkinnedMesh === true || mesh.isBatchedMesh === true) return

    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      if (isFadeMaterial(material)) callback(fadingShaderKey(mesh, material), mesh, material)
    }
  })
}

/** Settings that leave the shader and the pipeline alone, and those the fade itself switches. */
const IGNORED_PROPERTY = /^(?:is[A-Z]|_)|^(?:visible|version|uuid|name|opacity|userData|defines|outputNode)$/
/** Numbers whose value counts; of the others three's cache key reads only whether they are 0. */
const EXACT_NUMBERS = new Set(['side', 'blending', 'combine', 'normalMapType', 'depthFunc', 'blendSrc', 'blendDst', 'blendEquation'])

/** What tells the fading shaders and pipelines of two tile meshes apart, read without walking their nodes as three does. */
const fadingShaderKey = ({ geometry, receiveShadow }: Mesh, material: NodeMaterial): string => {
  let key = `${material.type},${getUnfadedOutputNode(material)?.id},${receiveShadow}`

  for (const [property, value] of Object.entries(material)) if (!IGNORED_PROPERTY.test(property)) key += `,${settingKey(property, value)}`

  return `${key}|${attributesKey(geometry)}`
}

const settingKey = (property: string, value: unknown): string => {
  if (typeof value === 'number') return EXACT_NUMBERS.has(property) ? String(value) : value === 0 ? '0' : '1'

  if (typeof value === 'function') return 'f'

  if (typeof value !== 'object' || value === null) return String(value)

  if ((value as Partial<Node>).isNode === true) return `n${(value as Node).id}.${(value as Node).version}`

  if (!isTexture(value)) return 'o'

  return `t${value.mapping}.${value.channel}.${value.type}.${value.colorSpace}.${value.magFilter}.${value.minFilter}.${value.wrapS}.${value.wrapT}`
}

const attributesKey = (geometry: BufferGeometry): string =>
  Object.entries(geometry.attributes)
    .map(([name, attribute]) => `${name}${attribute.itemSize}${attribute.normalized ? 'n' : ''}${attributeLayout(attribute)}`)
    .sort()
    .join(',')

const attributeLayout = (attribute: BufferAttribute | InterleavedBufferAttribute): string => {
  if (attribute instanceof BufferAttribute) return attribute.array.constructor.name

  return `${attribute.data.array.constructor.name}${attribute.data.stride}+${attribute.offset}`
}

const isTexture = (value: unknown): value is Texture => (value as Partial<Texture> | null)?.isTexture === true

/** Puts a one-pixel texture in place of each of the tile's, which go with the tile: the shader depends only on their settings. */
const detachTextures = (material: NodeMaterial): void => {
  const properties = material as unknown as Record<string, unknown>

  for (const [property, value] of Object.entries(properties)) if (isTexture(value)) properties[property] = placeholderFor(value)
}

const placeholderFor = (source: Texture): Texture => {
  const placeholder = new DataTexture(source.type === FloatType ? new Float32Array(4) : new Uint8Array(4), 1, 1)

  if (source.type === FloatType) placeholder.type = FloatType

  placeholder.mapping = source.mapping
  placeholder.channel = source.channel
  placeholder.colorSpace = source.colorSpace
  placeholder.magFilter = source.magFilter
  placeholder.minFilter = source.minFilter
  placeholder.wrapS = source.wrapS
  placeholder.wrapT = source.wrapT
  placeholder.needsUpdate = true

  return placeholder
}
