import { Atmosphere } from '@earthkit/globe'
import { AtmosphereParameters, getMieDensity, getRayleighDensity } from '@earthkit/globe/atmosphere'
import { useEffect } from 'react'
import { DataUtils, FloatType, HalfFloatType, PerspectiveCamera, RenderTarget, Scene, type Texture } from 'three'
import { float, Fn, screenCoordinate, vec4 } from 'three/tsl'
import { NodeMaterial, QuadMesh, WebGPURenderer } from 'three/webgpu'

/** Per-channel sums, non-finite count and a few texels of one lookup texture: compared across versions. */
interface TextureFingerprint {
  sums: number[]
  nonFinite: number
  samples: number[][]
}

export interface AtmosphereTestResult {
  backend: string
  /** Wall time of the generation (or cache load), as the library reports it. */
  generationTimeMilliseconds: number | null
  /** Whether the textures came from the persistent cache. */
  fromCache: boolean
  generationFrames: number | null
  /** Frame intervals during generation, in milliseconds. */
  frameIntervalsMilliseconds: number[]
  /** Frame intervals before generation started, for the baseline. */
  idleFrameIntervalsMilliseconds: number[]
  textures: Record<'transmittance' | 'irradiance' | 'scattering', TextureFingerprint>
  /** The largest difference, over near-level rays, between the shaders' transmittance over a short path and its integral. */
  shortPathError: number
}

declare global {
  interface Window {
    atmosphereTest?: AtmosphereTestResult | { error: string }
  }
}

const toFloats = (data: ArrayBufferView, texture: Texture): Float32Array => {
  if (texture.type !== HalfFloatType) return new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4)

  const halves = new Uint16Array(data.buffer, data.byteOffset, data.byteLength / 2)
  const floats = new Float32Array(halves.length)

  for (let index = 0; index < halves.length; index++) floats[index] = DataUtils.fromHalfFloat(halves[index]!)

  return floats
}

const fingerprint = async (renderer: WebGPURenderer, texture: Texture): Promise<TextureFingerprint> => {
  const target = (texture as Texture & { renderTarget: RenderTarget & { depth?: number } }).renderTarget
  const { width, height } = target
  const depth = target.depth ?? 1
  const sums = [0, 0, 0, 0]
  let nonFinite = 0
  const samples: number[][] = []

  for (let slice = 0; slice < depth; slice++) {
    const data = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height, 0, slice)
    const floats = toFloats(data as ArrayBufferView, texture)

    for (let index = 0; index < width * height * 4; index++) {
      const value = floats[index]!

      if (!Number.isFinite(value)) nonFinite++
      else sums[index % 4]! += value
    }

    if (slice === 0 || slice === depth >> 1 || slice === depth - 1) {
      for (const [x, y] of [
        [0, 0],
        [width >> 1, height >> 1],
        [width - 1, height - 1],
        [width >> 2, (height * 3) >> 2],
      ] as const) {
        const offset = (y * width + x) * 4

        samples.push([slice, x, y, ...Array.from(floats.subarray(offset, offset + 4))])
      }
    }
  }

  return { sums, nonFinite, samples }
}

const SHORT_PATHS_KILOMETERS = [0.02, 0.2]
const SHORT_PATH_ALTITUDE_KILOMETERS = 0.67
/** Elevations from -3.2° to 3.1°, a tenth of a degree apart. */
const SHORT_PATH_RAYS = 64
const elevationSine = (ray: number): number => Math.sin((((ray - SHORT_PATH_RAYS / 2) / 10) * Math.PI) / 180)

/** Transmittance over a path, integrated on the CPU. The ozone, tens of kilometres up, is left out. */
const integrateShortPath = (parameters: AtmosphereParameters, viewZenithCosine: number, distanceKilometers: number): number[] => {
  const steps = 100
  const bottom = parameters.bottomRadiusMeters / 1000
  const radius = bottom + SHORT_PATH_ALTITUDE_KILOMETERS
  let rayleigh = 0
  let mie = 0

  for (let step = 0; step < steps; step++) {
    const along = ((step + 0.5) / steps) * distanceKilometers
    const altitudeMeters = (Math.sqrt(along * along + 2 * radius * viewZenithCosine * along + radius * radius) - bottom) * 1000

    rayleigh += getRayleighDensity(parameters, altitudeMeters) / steps
    mie += getMieDensity(parameters, altitudeMeters) / steps
  }

  return (['x', 'y', 'z'] as const).map(channel =>
    Math.exp(-(parameters.rayleighScatteringPerMeter[channel] * rayleigh + parameters.mieExtinctionPerMeter[channel] * mie) * distanceKilometers * 1000),
  )
}

/** Reads `AtmosphereModel.getTransmittance` over short near-level paths, and compares it with the integral. */
const measureShortPaths = async (renderer: WebGPURenderer, { context, parameters }: Atmosphere): Promise<number> => {
  const { model, textures } = context
  let largest = 0

  for (const distanceKilometers of SHORT_PATHS_KILOMETERS) {
    const target = new RenderTarget(SHORT_PATH_RAYS, 1, { type: FloatType, depthBuffer: false })
    const material = new NodeMaterial()

    material.fragmentNode = Fn(() => {
      const radius = float(model.bottomRadiusKilometers + SHORT_PATH_ALTITUDE_KILOMETERS)
      const viewZenithCosine = screenCoordinate.x
        .floor()
        .sub(SHORT_PATH_RAYS / 2)
        .div(10)
        .radians()
        .sin()
        .toConst()
      const rayIntersectsGround = model.rayIntersectsGround(radius, viewZenithCosine)

      return vec4(model.getTransmittance(textures.transmittance, { radius, viewZenithCosine, distance: float(distanceKilometers), rayIntersectsGround }), 1)
    })()
    renderer.setRenderTarget(target)
    new QuadMesh(material).render(renderer)
    renderer.setRenderTarget(null)
    const pixels = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, SHORT_PATH_RAYS, 1)) as Float32Array

    for (let ray = 0; ray < SHORT_PATH_RAYS; ray++) {
      const expected = integrateShortPath(parameters, elevationSine(ray), distanceKilometers)

      for (let channel = 0; channel < 3; channel++) largest = Math.max(largest, Math.abs(pixels[ray * 4 + channel]! - expected[channel]!))
    }

    material.dispose()
    target.dispose()
  }

  return largest
}

const run = async (): Promise<AtmosphereTestResult> => {
  const params = new URLSearchParams(location.search)
  const renderer = new WebGPURenderer({ forceWebGL: params.has('webgl'), reversedDepthBuffer: true })

  await renderer.init()
  renderer.setSize(320, 240)
  document.body.append(renderer.domElement)
  const scene = new Scene()
  const camera = new PerspectiveCamera()

  const intervals: number[] = []
  let last = performance.now()

  void renderer.setAnimationLoop(time => {
    intervals.push(time - last)
    last = time
    renderer.render(scene, camera)
  })
  // Idle frames first, for the baseline frame interval.
  while (intervals.length < 30) {
    await new Promise(resolve => {
      requestAnimationFrame(resolve)
    })
  }

  const idle = intervals.splice(0)

  // `?approximated` precomputes the multiple scattering with Hillaire's table instead of the iterated orders.
  const multipleScattering = params.has('approximated') ? 'approximated' : 'iterated'
  // `?visibility=4000`: haze, metres.
  const visibilityMeters = Number(params.get('visibility') ?? 0)
  const parameters =
    visibilityMeters > 0 ? AtmosphereParameters.fromVisibility(visibilityMeters, { multipleScattering }) : AtmosphereParameters.create({ multipleScattering })
  const atmosphere = new Atmosphere({ parameters, cache: params.has('cache') })

  atmosphere.install(renderer)
  const ready = await atmosphere.ready
  const during = intervals.splice(0)

  void renderer.setAnimationLoop(null)
  if (ready !== true) throw new Error('generation failed')

  const textures = atmosphere.context.textures

  return {
    backend: (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true ? 'webgpu' : 'webgl2',
    generationTimeMilliseconds: atmosphere.generationTimeMilliseconds,
    fromCache: atmosphere.loadedFromCache,
    generationFrames: atmosphere.generationFrames,
    frameIntervalsMilliseconds: during,
    idleFrameIntervalsMilliseconds: idle,
    textures: {
      transmittance: await fingerprint(renderer, textures.transmittance),
      irradiance: await fingerprint(renderer, textures.irradiance),
      scattering: await fingerprint(renderer, textures.scattering),
    },
    shortPathError: await measureShortPaths(renderer, atmosphere),
  }
}

/** Generates the atmosphere's lookup textures alone and publishes their fingerprints on `window.atmosphereTest`. */
export const AtmosphereTest = () => {
  useEffect(() => {
    run().then(
      result => (window.atmosphereTest = result),
      error => (window.atmosphereTest = { error: String(error) }),
    )
  }, [])

  return null
}
