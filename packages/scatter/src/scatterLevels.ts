import { BackgroundCompilationGroup, compileInBackground } from '@earthkit/globe/rendering'
import { BufferAttribute, BufferGeometry, InstancedBufferAttribute, type Material } from 'three'
import { uniform } from 'three/tsl'
import type { Node, NodeMaterial } from 'three/webgpu'

import { scatterAttributeName } from './attributeName.js'
import type { CullingHandle, CullingLayout, CullingPool } from './gpuCulling.js'
import { ScatterImpostor, type ScatterImpostorOptions } from './impostor.js'
import {
  createContactShadowMaterial,
  createFadingMaterial,
  createImpostorMaterial,
  NO_SWITCH_METERS,
  type FadeUniforms,
  type FloatUniform,
  type LevelBand,
} from './scatterMaterials.js'
import type { ScatterLevel, ScatterLevelOfDetail } from './scatterTypes.js'

// A scatter's levels of detail per variant, built once from its options, and what its meshes and culling read of them.

/**
 * Internal: per object, from its instance matrix: its +y axis (unit) with its scale, and its +z and +x axes (unit).
 * @internal
 */
export const objectAxes = (matrices: Float32Array): { up: InstancedBufferAttribute; forward: InstancedBufferAttribute; right: InstancedBufferAttribute } => {
  const count = matrices.length / 16
  const up = new Float32Array(count * 4)
  const forward = new Float32Array(count * 3)
  const right = new Float32Array(count * 3)

  for (let index = 0; index < count; index++) {
    const start = index * 16
    const xx = matrices[start]!,
      xy = matrices[start + 1]!,
      xz = matrices[start + 2]!
    const xLength = Math.hypot(xx, xy, xz)
    const xInverse = xLength > 0 ? 1 / xLength : 0

    right[index * 3] = xx * xInverse
    right[index * 3 + 1] = xy * xInverse
    right[index * 3 + 2] = xz * xInverse
    const yx = matrices[start + 4]!,
      yy = matrices[start + 5]!,
      yz = matrices[start + 6]!
    const zx = matrices[start + 8]!,
      zy = matrices[start + 9]!,
      zz = matrices[start + 10]!
    const scale = Math.hypot(yx, yy, yz)
    const zLength = Math.hypot(zx, zy, zz)
    const inverse = scale > 0 ? 1 / scale : 0
    const zInverse = zLength > 0 ? 1 / zLength : 0

    up[index * 4] = yx * inverse
    up[index * 4 + 1] = yy * inverse
    up[index * 4 + 2] = yz * inverse
    up[index * 4 + 3] = scale
    forward[index * 3] = zx * zInverse
    forward[index * 3 + 1] = zy * zInverse
    forward[index * 3 + 2] = zz * zInverse
  }

  return { up: new InstancedBufferAttribute(up, 4), forward: new InstancedBufferAttribute(forward, 3), right: new InstancedBufferAttribute(right, 3) }
}

/**
 * What a variant's culling pool holds for these levels and the app's attributes.
 * @internal
 */
export const cullingLayout = (levels: readonly ScatterLevel[], attributeNames: readonly string[]): CullingLayout => {
  return {
    levels: levels.map(({ geometry }) => ({ count: geometry.index?.count ?? geometry.getAttribute('position').count, indexed: geometry.index !== null })),
    attributeNames: attributeNames.map(name => scatterAttributeName(name)),
    impostor: levels.some(level => level.impostor !== null),
    shadow: levels.some(level => level.contactShadow === true),
    // Where each level after the first takes over: its material's own uniform (held off with its impostor).
    switches: levels
      .filter(level => level.contactShadow !== true)
      .slice(1)
      .map(level => level.band.start ?? NEVER_SWITCHES),
  }
}

/**
 * A level's geometry drawing a tile's objects from its pool.
 * @internal
 */
export const poolGeometry = (pool: CullingPool, handle: CullingHandle, level: ScatterLevel, levelIndex: number): BufferGeometry => {
  return pool.createGeometry(handle, levelIndex, { geometry: level.geometry, impostor: level.impostor !== null, shadow: level.contactShadow === true })
}

/**
 * A geometry's widest reach from its vertical axis (y), in metres at scale 1.
 * @internal
 */
export const horizontalRadius = (geometry: BufferGeometry): number => {
  const positions = geometry.getAttribute('position')
  let reach = 0

  for (let index = 0; index < (positions?.count ?? 0); index++) reach = Math.max(reach, Math.hypot(positions!.getX(index), positions!.getZ(index)))

  return Math.max(reach, 1e-3)
}

let sharedImpostorQuad: BufferGeometry | null = null

/**
 * The quad an impostor draws per object: corners at ±1, two triangles, shared by every impostor level.
 * @internal
 */
const impostorQuad = (): BufferGeometry => {
  if (sharedImpostorQuad === null) {
    sharedImpostorQuad = new BufferGeometry()
    sharedImpostorQuad.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3))
    sharedImpostorQuad.setIndex([0, 1, 2, 0, 2, 3])
  }

  return sharedImpostorQuad
}

/** A switch distance never reached, for a level without one. */
const NEVER_SWITCHES = uniform(NO_SWITCH_METERS)

const DEFAULT_KEY = {}
const DEFAULT_VERTEX_COLOURS_KEY = {}
/** Background compilation groups by source material (or default), then by geometry attributes: see `compileLevels`. */
const compilationGroups = new WeakMap<object, Map<string, BackgroundCompilationGroup>>()

const compilationGroup = (sourceKey: object, signature: string): BackgroundCompilationGroup => {
  let bySignature = compilationGroups.get(sourceKey)

  if (bySignature === undefined) compilationGroups.set(sourceKey, (bySignature = new Map<string, BackgroundCompilationGroup>()))

  let group = bySignature.get(signature)

  if (group === undefined) bySignature.set(signature, (group = new BackgroundCompilationGroup()))

  return group
}

/** The attributes a geometry gives a pipeline: names and sizes, as three's pipeline cache tells geometries apart. */
const attributeSignature = (geometry: BufferGeometry): string => {
  return (
    Object.entries(geometry.attributes)
      .map(([name, value]) => `${name}${value.itemSize}${value.normalized ? 'n' : ''}`)
      .sort()
      .join(',') + (geometry.index === null ? '' : '|indexed')
  )
}

/** What building a scatter's levels reads: its geometries and materials, their levels of detail, the uniforms its materials share. */
export interface LevelSources {
  geometries: readonly BufferGeometry[]
  materials: readonly (Material | undefined)[]
  levelLists: readonly (readonly ScatterLevelOfDetail[] | null)[]
  uniforms: FadeUniforms
  /** Where the impostors made here (from `impostor: true` or options) go: the scatter owns them. */
  ownedImpostors: ScatterImpostor[]
}

/** One variant's sources while its levels are built. */
interface VariantSources {
  sources: LevelSources
  geometry: BufferGeometry
  material: Material | undefined
  simpler: readonly ScatterLevelOfDetail[]
  /** Clones by material passed, shared by the variants drawn alike at every distance. */
  clones: Map<unknown, NodeMaterial>
}

/** Where a level is drawn: from `startMeters` to `endMeters`, with its switch distances as uniforms. */
interface LevelSpan {
  startMeters: number
  endMeters: number
  band: LevelBand
}

/**
 * Internal: per geometry, its levels of detail from the nearest: the geometry itself, then those of `levelsOfDetail`.
 * @internal
 */
export const buildLevels = (sources: LevelSources): ScatterLevel[][] => {
  // One clone per material passed for the geometries drawn alike at every distance, which share it; a level of
  // detail has its own (its switch distances are its own uniforms).
  const clones = new Map<unknown, NodeMaterial>()

  return sources.geometries.map((geometry, index) =>
    buildVariantLevels({ sources, geometry, material: sources.materials[index], simpler: sources.levelLists[index] ?? [], clones }),
  )
}

const buildVariantLevels = (variant: VariantSources): ScatterLevel[] => {
  const { simpler } = variant
  const levels: ScatterLevel[] = []

  for (let at = 0; at <= simpler.length; at++) {
    const spec = at === 0 ? null : simpler[at - 1]!
    const startMeters = spec?.distanceMeters ?? 0
    const endMeters = at === simpler.length ? Infinity : simpler[at]!.distanceMeters
    const band: LevelBand = {
      start: startMeters > 0 ? (uniform(startMeters) as FloatUniform) : null,
      end: endMeters < Infinity ? (uniform(endMeters) as FloatUniform) : null,
    }
    const span: LevelSpan = { startMeters, endMeters, band }

    levels.push(spec?.impostor === undefined ? meshLevel(variant, spec, span) : impostorLevel(variant, spec, span))
  }

  return levels
}

const impostorLevel = (variant: VariantSources, spec: ScatterLevelOfDetail, span: LevelSpan): ScatterLevel => {
  const given = spec.impostor!
  const options: ScatterImpostorOptions = given === true || given instanceof ScatterImpostor ? {} : given
  const impostor =
    given instanceof ScatterImpostor
      ? given
      : new ScatterImpostor({ ...options, geometry: options.geometry ?? variant.geometry, material: options.material ?? variant.material })

  if (!(given instanceof ScatterImpostor)) variant.sources.ownedImpostors.push(impostor)

  const material = createImpostorMaterial(impostor, (impostor.material ?? variant.material) as NodeMaterial | undefined, variant.sources.uniforms, span.band)

  return {
    geometry: impostorQuad(),
    material,
    ...span,
    impostor,
    impostorState: { compiled: false, released: false, update: () => {} },
  }
}

const meshLevel = (variant: VariantSources, spec: ScatterLevelOfDetail | null, span: LevelSpan): ScatterLevel => {
  const { simpler, clones, sources } = variant
  const geometry = spec?.geometry ?? variant.geometry
  const levelMaterial = spec?.material ?? variant.material
  const vertexColors = geometry.hasAttribute('color')
  let material: NodeMaterial

  if (simpler.length === 0) {
    const key = levelMaterial ?? (vertexColors ? 'default with vertex colours' : 'default')

    material = clones.get(key) ?? createFadingMaterial(levelMaterial as NodeMaterial | undefined, vertexColors, sources.uniforms)
    clones.set(key, material)
  } else {
    // Objects still by the time impostors (drawn upright) take over: no doubled crown across the crossfade.
    const impostorSpec = simpler.find(each => each.impostor !== undefined)
    const stillFrom = impostorSpec === undefined ? null : (uniform(impostorSpec.distanceMeters) as FloatUniform)

    material = createFadingMaterial(levelMaterial as NodeMaterial | undefined, vertexColors, sources.uniforms, { band: span.band, stillFrom })
  }

  return { geometry, material, ...span, impostor: null, impostorState: null }
}

/**
 * Internal: per geometry, its contact shadows' disc: a quad, and a material with the object's radius (its footprint).
 * @internal
 */
export const buildShadowLevels = (
  footprintRadii: readonly number[],
  uniforms: FadeUniforms,
  shadow: { opacity: Node<'float'>; radius: Node<'float'>; distance: Node<'float'> },
): ScatterLevel[] => {
  return footprintRadii.map(radius => {
    const band: LevelBand = { start: null, end: null }
    const material = createContactShadowMaterial(radius, uniforms, shadow)

    compileInBackground(material, { onlyBeforeFirstDraw: true })

    return { geometry: impostorQuad(), material, startMeters: 0, endMeters: Infinity, band, impostor: null, impostorState: null, contactShadow: true }
  })
}

/** A clone's background compilation group: what it was cloned from, its kind of distance band and the geometries it draws. */
interface CompilationEntry {
  sourceKey: object
  band: string
  signatures: Set<string>
}

const compilationEntry = (level: ScatterLevel, source: Material | undefined): CompilationEntry => {
  const sourceKey = level.impostor ?? source ?? (level.material.vertexColors ? DEFAULT_VERTEX_COLOURS_KEY : DEFAULT_KEY)
  const band = `${level.impostor !== null ? 'impostor' : ''}${level.band.start !== null ? 'from' : ''}${level.band.end !== null ? 'to' : ''}`

  return { sourceKey, band, signatures: new Set() }
}

/**
 * Internal: compiles each clone in the background, in a group shared with the other scatters' clones that build the same
 * pipelines (the same material, kind of distance band and geometry attributes), into `groups`. Objects wait for their
 * shader rather than stall the frame; once drawn, a later change of shader compiles at once (see `compileInBackground`).
 * @internal
 */
export const compileLevels = (
  levels: readonly (readonly ScatterLevel[])[],
  sources: Pick<LevelSources, 'levelLists' | 'materials'>,
  groups: Map<NodeMaterial, BackgroundCompilationGroup>,
): void => {
  const compiled = new Map<NodeMaterial, CompilationEntry>()

  levels.forEach((variantLevels, index) => {
    variantLevels.forEach((level, levelIndex) => {
      const source = (levelIndex === 0 ? undefined : sources.levelLists[index]![levelIndex - 1]!.material) ?? sources.materials[index]
      let entry = compiled.get(level.material)

      if (entry === undefined) compiled.set(level.material, (entry = compilationEntry(level, source)))

      entry.signatures.add(attributeSignature(level.geometry))
    })
  })
  for (const [clone, { sourceKey, band, signatures }] of compiled) {
    const group = compilationGroup(sourceKey, `${band}|${[...signatures].sort().join(';')}`)

    groups.set(clone, group)
    compileInBackground(clone, { onlyBeforeFirstDraw: group })
  }
}

/**
 * Internal: the object's reach from its base, in metres, at scale 1, over every level: how far beyond a surface's sphere it may stand out.
 * @internal
 */
export const objectRadiusOf = (levels: readonly (readonly ScatterLevel[])[]): number => {
  return Math.max(
    ...levels.flat().map(({ geometry, impostor }) => {
      if (impostor !== null) return impostor.center.length() + impostor.viewRadius

      if (geometry.boundingSphere === null) geometry.computeBoundingSphere()

      return (geometry.boundingSphere?.center.length() ?? 0) + (geometry.boundingSphere?.radius ?? 0)
    }),
  )
}
