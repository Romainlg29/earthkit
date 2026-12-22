import type { Material } from 'three'
import { bool, materialColor, materialEmissive, materialMetalness, materialNormal, materialRoughness, vec4 } from 'three/tsl'
import { NodeMaterial, type Node } from 'three/webgpu'

import { endDiscardedFragments } from '../core/endDiscardedFragments.js'
import type { TerrainShadingDefinition, TerrainShadingInputs } from '../plugins/terrainShadings.js'

/**
 * A terrain tile material's slots are built in layers: the material's own nodes (its factory, `material`), the
 * library's (the flat map's normal), the imagery blend over the colour, then the plugins' terrain shadings. This module
 * owns the slots' node properties on terrain materials and rebuilds them when a layer changes, as
 * `wrapFadeNodeMaterial` owns `outputNode`.
 */

export type TerrainMaterialSlot = keyof TerrainShadingInputs

const SLOTS = ['color', 'roughness', 'metalness', 'normal', 'emissive', 'mask'] as const satisfies readonly TerrainMaterialSlot[]

const SLOT_PROPERTIES = {
  color: 'colorNode',
  roughness: 'roughnessNode',
  metalness: 'metalnessNode',
  normal: 'normalNode',
  emissive: 'emissiveNode',
  mask: 'maskNode',
} as const satisfies Record<TerrainMaterialSlot, string>

type SlotNodes = Record<TerrainMaterialSlot, Node | null>

/**
 * Built slots keyed by each base node in turn (`NO_NODE` for none), then by the blend's key. Weak in the nodes: a
 * factory that builds its nodes per tile (an anti-pattern, but a common one) must not keep every one alive.
 */
type ComposedCache = WeakMap<object, unknown>
const NO_NODE = {}

const cachedSlots = (cache: ComposedCache, bases: SlotNodes, overlayKey: string, build: () => SlotNodes): SlotNodes => {
  const level = chainLevel(cache, bases, true)!
  // The last level holds the blends by key, under one object.
  let byOverlay = level.get(NO_NODE) as Map<string, SlotNodes> | undefined

  if (byOverlay === undefined) {
    byOverlay = new Map()
    level.set(NO_NODE, byOverlay)
  }

  let nodes = byOverlay.get(overlayKey)

  if (nodes === undefined) {
    nodes = build()
    byOverlay.set(overlayKey, nodes)
  }

  return nodes
}

let nextSetId = 0

/** The shadings one terrain applies, shared by its tile materials. */
export class TerrainShadingSet {
  /** Tells the shaders of two terrains apart in the program cache. */
  readonly id = nextSetId++
  protected definitionsValue: readonly TerrainShadingDefinition[] = []
  protected versionValue = 0
  /** Built slots by bases and blend: tiles with the same layers share nodes, and so shaders. Weak in the bases. */
  composed: ComposedCache = new WeakMap()

  get definitions(): readonly TerrainShadingDefinition[] {
    return this.definitionsValue
  }

  get version(): number {
    return this.versionValue
  }

  /** Replaces the shadings, in the order they run. Recompose the materials after (`recomposeTerrainMaterial`). */
  setDefinitions(definitions: readonly TerrainShadingDefinition[]): void {
    this.definitionsValue = [...definitions]
    this.versionValue++
    this.composed = new WeakMap()
  }
}

interface TerrainMaterialState {
  bases: SlotNodes
  /** The imagery blend over a base colour, or null before the overlays first set it. */
  overlay: ((baseColor: Node | null) => Node) | null
  overlayKey: string
  shadings: TerrainShadingSet | null
  /** The program cache key of the slots as built. */
  key: string
}

const STATE = Symbol('TERRAIN_MATERIAL_STATE')

type TerrainMaterial = NodeMaterial & { [STATE]?: TerrainMaterialState }

/**
 * The layers behind each colour node this module built. A material cloned from a terrain material (imagery tile
 * splitting) copies the built nodes but not the state: it finds its layers here, so its bases are the factory's,
 * not the built nodes (which would blend the imagery, or run the shadings, twice). Its shadings come from its terrain's
 * plugins (`attachTerrainShadings`): an imagery blend without shadings is shared by every terrain.
 */
const origins: ComposedCache = new WeakMap()

/** The level of a weak chain over `nodes`, one level per slot: built slots or bases, weak in every node. */
const chainLevel = (root: ComposedCache, nodes: SlotNodes, create: boolean): WeakMap<object, unknown> | undefined => {
  let level: WeakMap<object, unknown> = root

  for (const slot of SLOTS) {
    const key = nodes[slot] ?? NO_NODE
    let next = level.get(key) as WeakMap<object, unknown> | undefined

    if (next === undefined) {
      if (!create) return undefined

      next = new WeakMap()
      level.set(key, next)
    }

    level = next
  }

  return level
}
/** Built slots of materials outside any set (no terrain shadings). */
const composedWithoutSet: ComposedCache = new WeakMap()

const isNodeMaterial = (material: Material): material is NodeMaterial => {
  return (material as { isNodeMaterial?: boolean }).isNodeMaterial === true
}

const slotNode = (material: NodeMaterial, slot: TerrainMaterialSlot): Node | null => {
  return ((material as unknown as Record<string, Node | null | undefined>)[SLOT_PROPERTIES[slot]] ?? null) as Node | null
}

const ensureState = (material: TerrainMaterial): TerrainMaterialState => {
  const existing = material[STATE]

  if (existing !== undefined) return existing

  const color = slotNode(material, 'color')
  // By every slot: without shadings, one imagery blend is shared by materials whose other slots differ.
  const current = Object.fromEntries(SLOTS.map(slot => [slot, slotNode(material, slot)])) as SlotNodes
  const origin = color === null ? undefined : (chainLevel(origins, current, false)?.get(NO_NODE) as SlotNodes | undefined)
  const bases = origin === undefined ? current : { ...origin }

  return setState(material, { bases, overlay: null, overlayKey: 'none', shadings: null, key: '' })
}

/** Program cache keys by the material's colour node, then by the nodes it holds. */
const programCacheKeys = new WeakMap<Node, Map<string, string>>()

/** The nodes a material holds directly, with their versions: the same for every tile of a terrain. */
const heldNodesKey = (material: NodeMaterial): string => {
  const properties = material as unknown as Record<string, Partial<Node> | null | undefined>
  let key = material.type

  for (const property of Object.keys(material)) {
    const node = properties[property]

    if (node?.isNode === true && !property.startsWith('_')) key += `,${property}${node.id}.${node.version}`
  }

  return key
}

/**
 * The material's own program cache key, read once per set of nodes instead of once per tile: three walks every node of the
 * shader for it (a millisecond or more under a sea), and a terrain's tiles share theirs. Asked again with the same nodes
 * (`needsUpdate` after a change inside one), it walks them again.
 */
const createSharedProgramCacheKey = (material: NodeMaterial): (() => string) => {
  const readKey = material.customProgramCacheKey.bind(material)

  // A key of the app's own may tell apart materials that hold the same nodes.
  if (material.customProgramCacheKey !== NodeMaterial.prototype.customProgramCacheKey) return readKey

  let lastNodes = ''

  return () => {
    const { colorNode } = material

    if (colorNode === null) return readKey()

    const nodes = heldNodesKey(material)
    const keys = programCacheKeys.get(colorNode) ?? new Map<string, string>()
    const known = nodes === lastNodes ? undefined : keys.get(nodes)

    lastNodes = nodes
    if (known !== undefined) return known

    const key = readKey()

    keys.set(nodes, key)
    programCacheKeys.set(colorNode, keys)

    return key
  }
}

const setState = (material: TerrainMaterial, state: TerrainMaterialState): TerrainMaterialState => {
  material[STATE] = state
  const baseProgramCacheKey = createSharedProgramCacheKey(material)

  material.customProgramCacheKey = () => `${baseProgramCacheKey()}:terrain:${state.key}`

  return state
}

/**
 * Gives a terrain material the shadings of its terrain. `TileMaterialReplacementPlugin` calls it on each new material,
 * `ImageOverlayPlugin` on each material it wraps (clones included).
 */
export const attachTerrainShadings = (material: Material, shadings: TerrainShadingSet | null): void => {
  if (!isNodeMaterial(material)) return

  const state = ensureState(material)

  if (state.shadings === shadings && state.key !== '') return

  state.shadings = shadings
  compose(material, state)
}

/** The node a layer below the shadings set in a slot (the factory's, or the library's), or null. */
export const getTerrainMaterialBase = (material: Material, slot: TerrainMaterialSlot): Node | null => {
  return isNodeMaterial(material) ? ensureState(material).bases[slot] : null
}

/** Sets the node under the imagery and shadings in a slot: the flat map's normal. */
export const setTerrainMaterialBase = (material: Material, slot: TerrainMaterialSlot, node: Node | null): void => {
  if (!isNodeMaterial(material)) return

  const state = ensureState(material)

  if (state.bases[slot] === node) return

  state.bases[slot] = node
  compose(material, state)
}

/**
 * Sets the imagery blend over the base colour. `key` names the blend in the program cache (its layer count):
 * `blend` must give the same node for the same key and base.
 */
export const setTerrainMaterialOverlay = (material: Material, key: string, blend: (baseColor: Node | null) => Node): void => {
  if (!isNodeMaterial(material)) return

  const state = ensureState(material)

  if (state.overlay !== null && state.overlayKey === key) return

  state.overlay = blend
  state.overlayKey = key
  compose(material, state)
}

/**
 * A copy of a terrain material with its slots built for its terrain's current shadings, leaving the material as it is:
 * what `recomposeTerrainMaterial` would make of it, to compile before the swap. Its nodes and program cache key are the
 * ones the material gets once recomposed, so that build and pipeline are reused then. Null for other materials.
 */
export const cloneRecomposedTerrainMaterial = (material: Material): NodeMaterial | null => {
  const state = (material as TerrainMaterial)[STATE]

  if (state === undefined || !isNodeMaterial(material)) return null

  const copy = material.clone() as TerrainMaterial
  // What the plugins hang on the material (the imagery's layer parameters, the fade's) and its defines, as they are.
  const source = material as unknown as Record<symbol, unknown>

  for (const key of Object.getOwnPropertySymbols(material)) if (key !== STATE) (copy as unknown as Record<symbol, unknown>)[key] = source[key]

  copy.defines = Object.defineProperties({}, Object.getOwnPropertyDescriptors(material.defines ?? {}))
  compose(copy, setState(copy, { ...state, bases: { ...state.bases }, key: '' }))
  // Its own properties in the material's order: three's material cache key hashes them in that order, and the material's
  // slots, defines and program key were added in another order than here.
  const values = copy as unknown as Record<string, unknown>
  const copied = new Map(Object.keys(copy).map(key => [key, values[key]]))

  for (const key of Object.keys(material)) {
    const value = copied.has(key) ? copied.get(key) : (material as unknown as Record<string, unknown>)[key]

    delete values[key]
    values[key] = value
  }

  return copy
}

/** Rebuilds a terrain material's slots after its terrain's shadings changed. Does nothing to other materials. */
export const recomposeTerrainMaterial = (material: Material): void => {
  const state = (material as TerrainMaterial)[STATE]

  if (state !== undefined && isNodeMaterial(material)) compose(material, state)
}

const compose = (material: TerrainMaterial, state: TerrainMaterialState): void => {
  const { bases, shadings } = state
  const basesKey = SLOTS.map(slot => bases[slot]?.id ?? '-').join(',')
  const cacheKey = `${basesKey}:${state.overlayKey}`
  const nodes = cachedSlots(shadings?.composed ?? composedWithoutSet, bases, state.overlayKey, () => {
    const built = buildSlots(state)

    if (built.color !== null && built.color !== bases.color) chainLevel(origins, built, true)!.set(NO_NODE, { ...bases })

    return built
  })

  state.key = `${cacheKey}:shadings${shadings === null ? '-' : `${shadings.id}.${shadings.version}`}`
  let changed = false
  const properties = material as unknown as Record<string, Node | null>

  for (const slot of SLOTS) {
    const property = SLOT_PROPERTIES[slot]

    if ((properties[property] ?? null) === nodes[slot]) continue

    properties[property] = nodes[slot]
    changed = true
  }

  if (changed) material.needsUpdate = true
}

/** Runs one shading over the inputs: the slots it returns replace theirs, and one that throws is skipped. */
const applyShading = (inputs: TerrainShadingInputs, definition: TerrainShadingDefinition): TerrainShadingInputs => {
  let outputs: Partial<TerrainShadingInputs>

  try {
    outputs = definition.shade(inputs)
  } catch (error) {
    console.error(`Terrain shading "${definition.name}": shade threw, the terrain is drawn without it. Fix its shade function.`, error)

    return inputs
  }

  const next = { ...inputs }

  for (const slot of SLOTS) {
    const node = outputs?.[slot]

    if (node != null) (next as Record<TerrainMaterialSlot, Node>)[slot] = node
  }

  return next
}

const buildSlots = ({ bases, overlay, shadings }: TerrainMaterialState): SlotNodes => {
  const color = overlay === null ? bases.color : overlay(bases.color)
  const definitions = shadings?.definitions ?? []

  if (definitions.length === 0) return { ...bases, color }

  let inputs: TerrainShadingInputs = {
    color: vec4((color ?? materialColor) as Node<'vec4'>) as unknown as Node<'vec4'>,
    roughness: (bases.roughness ?? materialRoughness) as Node<'float'>,
    metalness: (bases.metalness ?? materialMetalness) as Node<'float'>,
    normal: (bases.normal ?? materialNormal) as Node<'vec3'>,
    emissive: (bases.emissive ?? materialEmissive) as Node<'vec3'>,
    mask: (bases.mask ?? KEEP_EVERY_FRAGMENT) as Node<'bool'>,
  }

  for (const definition of definitions) inputs = applyShading(inputs, definition)

  // No shading masked: no discard in the shader.
  return { ...inputs, mask: inputs.mask === KEEP_EVERY_FRAGMENT ? bases.mask : endDiscardedFragments(inputs.mask) }
}

/** The mask shadings start from when the material has none: every fragment kept. */
const KEEP_EVERY_FRAGMENT = bool(true)
