// Precomputation sequence after Eric Bruneton's "Precomputed Atmospheric Scattering: a New Implementation" (2017),
// model.cc (Model::Precompute), BSD 3-Clause, notice in THIRD_PARTY_NOTICES.md. The passes of `AtmosphereTextures`.

import type { RenderTarget, RenderTarget3D, Texture } from 'three'
import { float, Fn, int, ivec2, ivec3, mrt, screenCoordinate, struct, texture3D, texture3DLoad, textureLoad, vec2, vec3, vec4 } from 'three/tsl'
import type { Node, NodeMaterial } from 'three/webgpu'

import type { AtmosphereModel, ScatteringCoordinates } from './AtmosphereModel.js'
import { PASS_COST, type MaterialFactory, type TransientTargets, type WorkUnit } from './atmosphereTextureTargets.js'
import {
  computeDirectIrradianceTexel,
  computeIndirectIrradiance,
  computeMultipleScattering,
  computeMultipleScatteringTableTexel,
  computeScatteringDensity,
  computeSingleScattering,
  computeTransmittanceTexel,
  type PreviousOrderTextures,
} from './precompute.js'

/** Single Rayleigh and Mie scattering of one texel, as the single-scattering pass computes them. */
const SingleScatteringStruct = /*#__PURE__*/ struct({ rayleigh: 'vec3', mie: 'vec3' }, 'AtmosphereSingleScattering')

/** What the precomputation's passes draw into and with: the lookup targets, the transient ones and the pass helpers. */
export interface PrecomputeContext {
  model: AtmosphereModel
  /** The 3D slice being drawn. */
  slice: Node<'float'>
  transmittanceTarget: RenderTarget
  irradianceTarget: RenderTarget
  scatteringTarget: RenderTarget3D
  transient: TransientTargets
  createMaterial: MaterialFactory
  /** `AtmosphereTextures.passUnits`. */
  passUnits: (target: RenderTarget, material: NodeMaterial, costPerTexel: number) => WorkUnit[]
}

/** The passes being listed and the fragment nodes they share. */
interface PassList {
  context: PrecomputeContext
  units: WorkUnit[]
  fragment2D: Node<'vec2'>
  texel2D: Node<'ivec2'>
  fragment3D: Node<'vec3'>
  texel3D: Node<'ivec3'>
  scatteringCoordinates: () => ScatteringCoordinates
  pass: (target: RenderTarget, material: NodeMaterial, costPerTexel: number) => void
  singleRayleigh: Texture
  singleMie: Texture
  approximated: boolean
}

/** Transmittance, direct irradiance, the multiple-scattering table (approximated) and single scattering. */
const addFirstOrderPasses = (list: PassList): void => {
  const { context, pass, fragment2D, texel3D, singleRayleigh, singleMie, approximated } = list
  const { model, transient, createMaterial } = context
  const transmittance = context.transmittanceTarget.texture
  const singleTarget = transient.singleScattering

  pass(context.transmittanceTarget, createMaterial(Fn(() => vec4(computeTransmittanceTexel(model, fragment2D), 1))()), PASS_COST.transmittance)
  pass(transient.deltaIrradiance, createMaterial(Fn(() => vec4(computeDirectIrradianceTexel(model, transmittance, fragment2D), 1))()), PASS_COST.copy)
  // Ground irradiance only holds indirect light: the sun's direct light is computed at runtime.
  pass(context.irradianceTarget, createMaterial(vec4(0)), PASS_COST.copy)

  // Approximated multiple scattering: Hillaire's table first, read by the single-scattering pass.
  const multipleScatteringTable = approximated ? transient.createMultipleScatteringTable(model.hardwareFiltering) : undefined

  if (multipleScatteringTable !== undefined) {
    pass(
      multipleScatteringTable,
      createMaterial(Fn(() => vec4(computeMultipleScatteringTableTexel(model, transmittance, fragment2D), 1))()),
      PASS_COST.multipleScatteringTable,
    )
  }

  // Single Rayleigh and Mie scattering, integrated once and written to both textures of one target. A multiple-render-target
  // output must be the material's fragment node itself, so the integration returns a struct, held in a variable, read twice.
  const singleCall = Fn(() => {
    const { rayleigh, mie } = computeSingleScattering(model, transmittance, list.scatteringCoordinates(), multipleScatteringTable?.texture)

    return SingleScatteringStruct(rayleigh, mie)
  })() as unknown as { toVar(name: string): { get(member: 'rayleigh' | 'mie'): Node<'vec3'> } }
  const single = singleCall.toVar('singleScattering')
  const singleScattering = mrt({ [singleRayleigh.name]: vec4(single.get('rayleigh'), 1), [singleMie.name]: vec4(single.get('mie'), 1) })

  pass(singleTarget, createMaterial(singleScattering), approximated ? PASS_COST.singleScatteringWithTable : PASS_COST.singleScattering)
  // The scattering texture packs them as (Rayleigh, Mie red): copied exactly, texel for texel.
  const combineSingle = Fn(() => vec4(texture3DLoad(singleRayleigh, texel3D, int(0)).rgb, texture3DLoad(singleMie, texel3D, int(0)).r))()

  pass(context.scatteringTarget, createMaterial(combineSingle), PASS_COST.copy)
}

/** The scattering density and indirect irradiance materials of each order, made once per distinct shader. */
interface OrderMaterials {
  density: (order: number) => NodeMaterial
  indirectIrradiance: (order: number) => NodeMaterial
}

/** Order 2 reads single scattering; later orders all read the previous multiple scattering, so their shaders compile once. */
const createOrderMaterials = (list: PassList, previous: PreviousOrderTextures): OrderMaterials => {
  const { context, fragment2D } = list
  const { model, transient, createMaterial } = context
  const transmittance = context.transmittanceTarget.texture
  const irradianceSize = model.parameters.textureSizesTexels.irradiance
  const densityMaterials = new Map<number, NodeMaterial>()
  const indirectIrradianceMaterials = new Map<number, NodeMaterial>()
  const density = (order: number): NodeMaterial => {
    const key = Math.min(order, 3)
    let material = densityMaterials.get(key)

    if (material === undefined) {
      const densityNode = Fn(() => {
        const coordinates = list.scatteringCoordinates()
        const groundIrradiance = transient.deltaIrradiance.texture
        const { scatteringDensityAngularSamples, higherOrderScatteringDensityAngularSamples } = model.parameters
        const samples = key === 2 ? scatteringDensityAngularSamples : (higherOrderScatteringDensityAngularSamples ?? scatteringDensityAngularSamples)

        return vec4(computeScatteringDensity(model, { transmittance, previous, groundIrradiance, coordinates, order: key, angularSamples: samples }), 1)
      })()

      material = createMaterial(densityNode)
      densityMaterials.set(key, material)
    }

    return material
  }
  const indirectIrradiance = (order: number): NodeMaterial => {
    const key = Math.min(order, 2)
    let material = indirectIrradianceMaterials.get(key)

    if (material === undefined) {
      const irradiance = Fn(() => {
        const { radius, sunZenithCosine } = model.radiusAndSunCosineFromIrradianceTextureUv(fragment2D.div(vec2(irradianceSize.x, irradianceSize.y)))

        return vec4(computeIndirectIrradiance(model, previous, { radius, sunZenithCosine }, key), 1)
      })()

      material = createMaterial(irradiance)
      indirectIrradianceMaterials.set(key, material)
    }

    return material
  }

  return { density, indirectIrradiance }
}

/** Bruneton's orders one by one: density, ground irradiance, then multiple scattering added to the scattering texture. */
const addIteratedOrderPasses = (list: PassList, materials: OrderMaterials, irradiancePasses: () => void): void => {
  const { context, pass, fragment3D, singleRayleigh, singleMie } = list
  const { model, transient, createMaterial } = context
  const transmittance = context.transmittanceTarget.texture
  const singleTarget = transient.singleScattering
  const scatteringSize = model.parameters.getScatteringTextureSizeTexels()
  const accumulateScattering = createMaterial(
    Fn(() => {
      const uvw = fragment3D.div(vec3(scatteringSize.x, scatteringSize.y, scatteringSize.z))
      const multiple = texture3D(singleRayleigh, uvw).level(float(0)).rgb

      // Stored divided by the Rayleigh phase function, which runtime lookups multiply back.
      return vec4(multiple.div(model.rayleighPhaseFunction(list.scatteringCoordinates().viewSunCosine)), 0)
    })(),
    true,
  )
  const multiple = Fn(() => vec4(computeMultipleScattering(model, transmittance, transient.deltaScatteringDensity.texture, list.scatteringCoordinates()), 1))()
  const multipleScattering = createMaterial(mrt({ [singleRayleigh.name]: multiple, [singleMie.name]: vec4(0) }))

  const densityCost = (samples: number): number => PASS_COST.scatteringDensity * (samples / 8) ** 2
  const { scatteringDensityAngularSamples, higherOrderScatteringDensityAngularSamples } = model.parameters

  for (let order = 2; order <= model.parameters.scatteringOrders; order++) {
    const samples = order === 2 ? scatteringDensityAngularSamples : (higherOrderScatteringDensityAngularSamples ?? scatteringDensityAngularSamples)

    pass(transient.deltaScatteringDensity, materials.density(order), densityCost(samples))
    pass(transient.deltaIrradiance, materials.indirectIrradiance(order - 1), PASS_COST.indirectIrradiance)
    irradiancePasses()
    pass(singleTarget, multipleScattering, PASS_COST.multipleScattering)
    pass(context.scatteringTarget, accumulateScattering, PASS_COST.copy)
  }
}

/** The pass sequence of Bruneton's Model::Precompute, as frame-sized units (`AtmosphereTextures.createUnits`). */
export const createPrecomputeUnits = (context: PrecomputeContext): WorkUnit[] => {
  const { model, transient, createMaterial } = context
  const units: WorkUnit[] = []
  const texel2D = ivec2(int(screenCoordinate.x), int(screenCoordinate.y))
  const fragment3D = vec3(screenCoordinate, context.slice.add(0.5))
  const texel3D = ivec3(int(screenCoordinate.x), int(screenCoordinate.y), int(context.slice))
  const [singleRayleigh, singleMie] = transient.singleScattering.textures as [Texture, Texture]
  const list: PassList = {
    context,
    units,
    fragment2D: screenCoordinate,
    texel2D,
    fragment3D,
    texel3D,
    scatteringCoordinates: () => model.coordinatesFromScatteringFragmentCoordinate(fragment3D),
    pass: (target, material, costPerTexel) => {
      units.push(...context.passUnits(target, material, costPerTexel))
    },
    singleRayleigh,
    singleMie,
    approximated: model.parameters.multipleScattering === 'approximated',
  }

  addFirstOrderPasses(list)

  // The single-scattering target is reused for the multiple scattering of the previous order once single scattering is
  // no longer needed: Rayleigh's texture takes it, Mie's is cleared.
  const previous: PreviousOrderTextures = { singleRayleigh, singleMie, multiple: singleRayleigh }
  const irradiance = context.irradianceTarget.texture
  // 32-bit irradiance is accumulated by ping-pong (sum into a scratch target, copy back), not blending, which many GPUs
  // cannot do on 32-bit floats.
  const sumIrradiance = createMaterial(textureLoad(irradiance, texel2D, 0).add(textureLoad(transient.deltaIrradiance.texture, texel2D, 0)))
  const copyIrradiance = createMaterial(textureLoad(transient.irradianceSum.texture, texel2D, 0))
  const irradiancePasses = (): void => {
    list.pass(transient.irradianceSum, sumIrradiance, PASS_COST.copy)
    list.pass(context.irradianceTarget, copyIrradiance, PASS_COST.copy)
  }
  const materials = createOrderMaterials(list, previous)

  // With the approximation, the scattering texture already holds every order: the ground's sky light follows from it in
  // one irradiance pass (`getScatteringOfOrder` of order 1 reads Rayleigh's texture, the higher orders included).
  if (list.approximated) {
    list.pass(transient.deltaIrradiance, materials.indirectIrradiance(1), PASS_COST.indirectIrradiance)
    irradiancePasses()
  } else addIteratedOrderPasses(list, materials, irradiancePasses)

  return units
}
