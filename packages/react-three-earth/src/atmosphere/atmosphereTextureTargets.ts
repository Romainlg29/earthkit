// Render-target handling (slice-by-slice 3D rendering) after takram three-geospatial (MIT, (c) 2024 Shota Matsuda),
// @takram/three-atmosphere src/webgpu/AtmosphereLUTTexturesWebGL.ts. The targets and passes of `AtmosphereTextures`.

import {
  AddEquation,
  Data3DTexture,
  DataTexture,
  CustomBlending,
  FloatType,
  HalfFloatType,
  LinearFilter,
  NearestFilter,
  NoColorSpace,
  OneFactor,
  RenderTarget,
  RenderTarget3D,
  RGBAFormat,
  type Texture,
  type TextureDataType,
  type Vector3,
} from 'three'
import { int, ivec2, ivec3, screenCoordinate, texture3DLoad, textureLoad } from 'three/tsl'
import type { NodeMaterial, Node } from 'three/webgpu'

import type { AtmosphereModel } from './AtmosphereModel.js'
import type { AtmosphereTextureData } from './AtmosphereTextureCache.js'
import type { LookupTargets } from './atmosphereTextureChecks.js'
import { MULTIPLE_SCATTERING_TABLE_SIZE_TEXELS } from './precompute.js'

/**
 * Transmittance and irradiance: always 32-bit floats (Bruneton: 16-bit "gives artifacts" there), never
 * blended, filtered by the GPU where it can filter 32-bit floats and by hand otherwise (see
 * `AtmosphereModel.sampleBilinear`).
 */
export const createPreciseTarget = (name: string, width: number, height: number, hardwareFiltering: boolean): RenderTarget => {
  const target = new RenderTarget(width, height, { depthBuffer: false, format: RGBAFormat, type: FloatType })

  configureTexture(target.texture, name, hardwareFiltering ? LinearFilter : NearestFilter)

  return target
}

/**
 * Scattering: filtered by the GPU, 32-bit or half floats (see `selectScatteringType`). With several
 * names, one target with a texture per name, written together by a multiple-render-target pass whose
 * outputs carry those names.
 */
export const createScatteringTarget = (names: string[], size: { x: number; y: number; z: number }, type: TextureDataType = HalfFloatType): RenderTarget3D => {
  const target = new RenderTarget3D(size.x, size.y, size.z, { depthBuffer: false, format: RGBAFormat, type, count: names.length })

  target.textures.forEach((texture, index) => configureTexture(texture, names[index]!, LinearFilter))

  return target
}

export /** Names a lookup texture and sets its filter, without mipmaps or colour space. */
const configureTexture = (result: Texture, name: string, filter: typeof LinearFilter | typeof NearestFilter): void => {
  result.name = name
  result.minFilter = filter
  result.magFilter = filter
  result.colorSpace = NoColorSpace
  result.generateMipmaps = false
}

/** Adds the pass output to what the target holds, for accumulating scattering orders. */
export const makeAdditive = (material: NodeMaterial): NodeMaterial => {
  material.transparent = true
  material.blending = CustomBlending
  material.blendEquation = AddEquation
  material.blendSrc = OneFactor
  material.blendDst = OneFactor
  material.blendEquationAlpha = AddEquation
  material.blendSrcAlpha = OneFactor
  material.blendDstAlpha = OneFactor

  return material
}

export type MaterialFactory = (fragment: Node, additive?: boolean) => NodeMaterial

/** Full-screen draws run together: a 2D pass, or slices of a 3D pass. */
export interface WorkUnit {
  target: RenderTarget
  material: NodeMaterial
  /** The slices to draw (3D targets), or [0]; a number n stands for slices 0 to n - 1. */
  slices: number[] | number
  /** Relative GPU cost: estimated texture fetches (or equivalent work) per texel, times texels. */
  weight: number
}

/**
 * Rough texture fetches per texel of each pass, for `GenerationPacer`. Only their ratios matter: the pacer
 * measures milliseconds per unit of weight. Loops count their samples times the lookups in each.
 */
export const PASS_COST = {
  /** 500 transmittance integration steps, arithmetic only. */
  transmittance: 125,
  copy: 1,
  /** 51 samples, two transmittance lookups each. */
  singleScattering: 102,
  /** 64 directions × 21 steps, two transmittance lookups each (a table of 32 × 32 texels). */
  multipleScatteringTable: 2700,
  /** The same, plus a filtered read of the multiple-scattering table (four loads without hardware filtering) each. */
  singleScatteringWithTable: 200,
  /** 2 × 8 × 16 directions, a scattering lookup (two fetches) each, plus ground terms. */
  scatteringDensity: 600,
  /** 16 × 64 directions, one or two scattering lookups each. */
  indirectIrradiance: 2048,
  /** 51 samples, a scattering lookup (two fetches) and a transmittance lookup each. */
  multipleScattering: 153,
} as const

/** Intermediate textures, released once the lookup textures are generated. */
export class TransientTargets {
  readonly deltaIrradiance: RenderTarget
  readonly irradianceSum: RenderTarget
  /** Single Rayleigh and Mie scattering; later, multiple scattering of the previous order (Rayleigh's texture). */
  readonly singleScattering: RenderTarget3D
  protected readonly scatteringType: TextureDataType
  protected readonly scatteringSize: Vector3
  protected densityTarget: RenderTarget3D | null = null
  /** Hillaire's multiple-scattering table, with `multipleScattering: 'approximated'`. */
  protected multipleScatteringTable: RenderTarget | null = null

  constructor(model: AtmosphereModel, scatteringType: TextureDataType, hardwareFiltering: boolean) {
    const irradianceSize = model.parameters.textureSizesTexels.irradiance

    this.scatteringSize = model.parameters.getScatteringTextureSizeTexels()
    this.deltaIrradiance = createPreciseTarget('atmosphereDeltaIrradiance', irradianceSize.x, irradianceSize.y, hardwareFiltering)
    this.irradianceSum = createPreciseTarget('atmosphereIrradianceSum', irradianceSize.x, irradianceSize.y, hardwareFiltering)
    this.singleScattering = createScatteringTarget(['atmosphereDeltaRayleigh', 'atmosphereDeltaMie'], this.scatteringSize, scatteringType)
    this.scatteringType = scatteringType
  }

  /** The scattering density of one order, for the iterated orders only (allocated on first use). */
  get deltaScatteringDensity(): RenderTarget3D {
    this.densityTarget ??= createScatteringTarget(['atmosphereDeltaScatteringDensity'], this.scatteringSize, this.scatteringType)

    return this.densityTarget
  }

  createMultipleScatteringTable(hardwareFiltering: boolean): RenderTarget {
    const size = MULTIPLE_SCATTERING_TABLE_SIZE_TEXELS

    this.multipleScatteringTable ??= createPreciseTarget('atmosphereMultipleScatteringTable', size, size, hardwareFiltering)

    return this.multipleScatteringTable
  }

  dispose(): void {
    for (const target of [this.deltaIrradiance, this.irradianceSum, this.singleScattering]) target.dispose()

    this.densityTarget?.dispose()
    this.multipleScatteringTable?.dispose()
  }
}

/**
 * Units drawing a full-screen pass into a 2D target, or into the slices of a 3D one: one unit per slice for costly
 * passes, one for all slices of a cheap one (a copy), so that cheap passes never cost a frame per slice.
 */
export const createPassUnits = (target: RenderTarget, material: NodeMaterial, costPerTexel: number): WorkUnit[] => {
  const depth = target instanceof RenderTarget3D ? target.depth : 1
  const weight = costPerTexel * target.width * target.height

  if (costPerTexel <= PASS_COST.copy) return [{ target, material, slices: depth, weight: weight * depth }]

  return Array.from({ length: depth }, (_value, slice) => ({ target, material, slices: [slice], weight }))
}

/** A 3D texture holding cached scattering data, in its own type, for the upload pass into `target`. */
export const createScatteringSource = (data: AtmosphereTextureData, target: RenderTarget3D): Data3DTexture => {
  const source = new Data3DTexture(data.scattering, target.width, target.height, target.depth)

  source.format = RGBAFormat
  source.type = data.scatteringHalfFloat ? HalfFloatType : FloatType
  configureTexture(source, 'atmosphereCachedScattering', NearestFilter)
  source.needsUpdate = true

  return source
}

/** What copy passes draw into: the lookup targets, the slice uniform, a material factory and `passUnits`. */
export interface CopyPassContext {
  targets: LookupTargets
  slice: Node<'float'>
  createMaterial: (fragment: Node) => NodeMaterial
  passUnits: (target: RenderTarget, material: NodeMaterial, costPerTexel: number) => WorkUnit[]
}

/** Units copying three textures, texel for texel, into the lookup targets (an upload or `AtmosphereTextures.copyFrom`). */
export const createCopyUnits = (context: CopyPassContext, sources: { transmittance: Texture; irradiance: Texture; scattering: Texture }): WorkUnit[] => {
  const { targets, createMaterial, passUnits } = context
  const texel2D = ivec2(int(screenCoordinate.x), int(screenCoordinate.y))
  const texel3D = ivec3(int(screenCoordinate.x), int(screenCoordinate.y), int(context.slice))

  return [
    ...passUnits(targets.transmittance, createMaterial(textureLoad(sources.transmittance, texel2D, 0)), PASS_COST.copy),
    ...passUnits(targets.irradiance, createMaterial(textureLoad(sources.irradiance, texel2D, 0)), PASS_COST.copy),
    ...passUnits(targets.scattering, createMaterial(texture3DLoad(sources.scattering, texel3D, int(0))), PASS_COST.copy),
  ]
}

/** A 2D texture holding cached 32-bit data, for the upload pass into `target`. */
export const createDataSource = (array: Float32Array, target: RenderTarget): DataTexture => {
  const source = new DataTexture(array, target.width, target.height, RGBAFormat, FloatType)

  configureTexture(source, 'atmosphereCachedTexture', NearestFilter)
  source.needsUpdate = true

  return source
}
