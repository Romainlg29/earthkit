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
import { isFadeLeftUncompiled } from './FadeMaterialManager.js'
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

/** The most fading shaders kept compiled for one tiles renderer: tiles with others compile them as they fade. */
const MAXIMUM_STAND_INS = 16
/**
 * The most stand-ins for materials that differ only in which nodes they hold: an app's `material` callback may make nodes
 * for every tile, and their shaders then usually come out the same, which three compiles once.
 */
const MAXIMUM_STAND_INS_PER_KIND = 4

/**
 * Compiles the shaders tiles fade with before any tile fades: a shader first met in a swap of level of detail would
 * compile in that frame and block it. One zero-scale mesh per distinct shader stands beside the tiles, drawn with them on
 * every frame, so a change of lights or of render target compiles it again, in the background too.
 *
 * @internal
 */
export class FadeWarmUps {
  /** By the key of their shader; null for one that is left to compile as its tiles fade. */
  protected readonly standIns = new Map<string, StandIn | null>()
  /** How many keys of `standIns` differ only in their nodes. */
  protected readonly kinds = new Map<string, number>()
  /** Tiles on screen with a shader that has no stand-in yet. */
  protected readonly queued = new Set<Tile>()
  /** Whether `update` has stand-ins to make. */
  protected due = false

  constructor(protected readonly tiles: FadeWarmUpTiles) {}

  /** Whether tiles can fade now without compiling a shader. */
  get ready(): boolean {
    if (this.due) return false

    for (const standIn of this.standIns.values()) {
      if (standIn !== null && (!standIn.met || isCompiling(standIn.mesh.material as Material))) return false
    }

    return true
  }

  /** Follows a tile that shows. Returns whether no shader it fades with misses its stand-in. */
  show(tile: Tile): boolean {
    let known = true

    forEachFadingShader(tile, shader => {
      known &&= !this.needsStandIn(shader)
    })

    if (known) return true

    this.queued.add(tile)
    this.requestUpdate()

    return false
  }

  /** Forgets a tile that hides. Returns whether no shader it fades with missed its stand-in. */
  hide(tile: Tile): boolean {
    return !this.queued.delete(tile)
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
    for (const standIn of this.standIns.values()) {
      if (standIn === null) continue

      for (const texture of texturesOf(standIn.mesh.material as Material)) texture.dispose()

      disposeStandInMesh(standIn.mesh)
    }

    this.standIns.clear()
    this.kinds.clear()
    this.queued.clear()
    this.due = false
  }

  protected needsStandIn({ key, kind }: FadingShader): boolean {
    return !this.standIns.has(key) && this.standIns.size < MAXIMUM_STAND_INS && (this.kinds.get(kind) ?? 0) < MAXIMUM_STAND_INS_PER_KIND
  }

  /** Makes at most one stand-in, and asks for another `update` then. Returns whether the tile needs none any more. */
  protected makeStandIns(tile: Tile): boolean {
    let complete = true

    forEachFadingShader(tile, shader => {
      if (!this.needsStandIn(shader)) return

      complete = false
      // After the tiles' own shader, which the first picture waits for: the two would compete for the driver's compiler.
      if (this.due || !whenFirstDrawn(shader.material, this.requestUpdate)) return

      this.kinds.set(shader.kind, (this.kinds.get(shader.kind) ?? 0) + 1)
      this.standIns.set(shader.key, readsOwnTexture(shader.material) ? null : this.createStandIn(shader))
      this.requestUpdate()
    })

    return complete
  }

  protected createStandIn({ mesh: tileMesh, material: tileMaterial }: FadingShader): StandIn {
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
    this.tiles.group.add(mesh)

    return standIn
  }

  protected readonly requestUpdate = (): void => {
    this.due = true
    this.tiles.dispatchEvent({ type: 'needs-render' })
  }
}

/** A material of a tile's mesh, as the tile fades with it. */
interface FadingShader {
  /** What tells its shader and pipeline from others'. */
  key: string
  /** The same without which nodes the material holds. */
  kind: string
  mesh: Mesh
  material: NodeMaterial
}

/**
 * Calls back for each material a tile fades with. Meshes only: lines, instanced meshes (three builds their count into the
 * shader) and skinned ones compile their fade when they first fade.
 */
const forEachFadingShader = (tile: Tile, callback: (shader: FadingShader) => void): void => {
  const { engineData } = tile as { engineData?: { scene?: Object3D | null } }

  engineData?.scene?.traverse(object => {
    const mesh = object as Mesh & { isInstancedMesh?: boolean; isSkinnedMesh?: boolean; isBatchedMesh?: boolean }

    if (!mesh.isMesh || mesh.isInstancedMesh === true || mesh.isSkinnedMesh === true || mesh.isBatchedMesh === true) return

    const { material } = mesh

    if (!Array.isArray(material) && isFadeMaterial(material)) callback(fadingShaderOf(mesh, material))
  })
}

/** Settings that leave the shader and the pipeline alone, and those the fade itself switches. */
const IGNORED_PROPERTY = /^(?:is[A-Z]|_)|^(?:visible|version|uuid|name|opacity|userData|defines|outputNode)$/
/** Numbers whose value counts; of the others three's cache key reads only whether they are 0. */
const EXACT_NUMBERS = new Set(['side', 'blending', 'combine', 'normalMapType', 'depthFunc', 'blendSrc', 'blendDst', 'blendEquation'])

/** Reads what tells fading shaders and pipelines apart, without walking the material's nodes as three does. */
const fadingShaderOf = (mesh: Mesh, material: NodeMaterial): FadingShader => {
  const settings = material as unknown as Record<string, unknown>
  let kind = `${material.type},${mesh.receiveShadow},${attributesKey(mesh.geometry)}`
  let nodes = nodeKey(getUnfadedOutputNode(material))

  const read = (property: string): void => {
    if (IGNORED_PROPERTY.test(property)) return

    const value = settings[property]

    if (isNode(value)) {
      kind += ',n'
      nodes += nodeKey(value)
    } else kind += `,${settingKey(property, value)}`
  }

  for (const property of Object.keys(material)) read(property)

  for (const property of accessorsOf(material)) read(property)

  return { key: `${kind}|${nodes}`, kind, mesh, material }
}

const accessorsByPrototype = new WeakMap<object, readonly string[]>()

/** Settings three keeps behind accessors (`alphaTest`, `transmission`, `clearcoat`), which `Object.keys` leaves out. */
const accessorsOf = (material: NodeMaterial): readonly string[] => {
  const own = Object.getPrototypeOf(material) as object
  const known = accessorsByPrototype.get(own)

  if (known !== undefined) return known

  const names = new Set<string>()

  for (let prototype = own; prototype !== Object.prototype; prototype = Object.getPrototypeOf(prototype) as object) {
    for (const [name, { get }] of Object.entries(Object.getOwnPropertyDescriptors(prototype))) if (get !== undefined) names.add(name)
  }

  const accessors = [...names]

  accessorsByPrototype.set(own, accessors)

  return accessors
}

const isNode = (value: unknown): value is Node => (value as Partial<Node> | null | undefined)?.isNode === true

const nodeKey = (node: Node | null): string => (node === null ? '-' : `n${node.id}.${node.version}`)

const settingKey = (property: string, value: unknown): string => {
  if (typeof value === 'number') return EXACT_NUMBERS.has(property) ? String(value) : value === 0 ? '0' : '1'

  if (typeof value === 'function') return 'f'

  if (typeof value !== 'object' || value === null) return String(value)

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

const texturesOf = (material: Material): Texture[] => Object.values(material).filter(value => isTexture(value))

/** Whether a material's nodes sample a texture that goes with its tile: a stand-in would sample it after it is freed. */
const readsOwnTexture = (material: NodeMaterial): boolean => {
  if (isFadeLeftUncompiled(material)) return true

  const textures = new Set<unknown>(texturesOf(material))
  let found = false

  if (textures.size === 0) return false

  const look = (node: Node): void => {
    found ||= textures.has((node as { value?: unknown }).value)
  }

  for (const value of Object.values(material)) if (isNode(value)) value.traverse(look)

  return found
}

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
