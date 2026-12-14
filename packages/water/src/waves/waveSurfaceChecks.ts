import { DataArrayTexture, HalfFloatType, LinearFilter, RepeatWrapping, RGBAFormat } from 'three'
import type { WebGPURenderer } from 'three/webgpu'

import type { SeaStateOptions } from './spectrum.js'

/**
 * Throws unless the option is in range, saying which.
 *
 * @internal
 */
export const checkComputeGridSize = (computeGridSize: number): void => {
  if (!Number.isInteger(Math.log2(computeGridSize)) || computeGridSize < 16 || computeGridSize > 512) {
    throw new Error(`WaveSurface: computeGridSize must be a power of two from 16 to 512, got ${computeGridSize}.`)
  }
}

/**
 * Throws unless the option is in range, saying which.
 *
 * @internal
 */
export const checkFramesPerSimulationStep = (framesPerSimulationStep: number): void => {
  if (!Number.isInteger(framesPerSimulationStep) || framesPerSimulationStep < 1 || framesPerSimulationStep > 8) {
    throw new Error(`WaveSurface: framesPerSimulationStep must be a whole number from 1 to 8, got ${framesPerSimulationStep}.`)
  }
}

/**
 * Whether the renderer runs on WebGPU (not its WebGL2 fallback).
 *
 * @internal
 */
export const isWebGPUBackend = (renderer: WebGPURenderer): boolean => {
  return (renderer.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend === true
}

/**
 * Whether two sea states draw the same waves.
 *
 * @internal
 */
export const sameSeaState = (first: SeaStateOptions, second: SeaStateOptions): boolean => {
  if (
    first.windSpeedMetersPerSecond !== second.windSpeedMetersPerSecond ||
    first.windDirectionDegrees !== second.windDirectionDegrees ||
    first.fetchKilometers !== second.fetchKilometers ||
    first.temperatureCelsius !== second.temperatureCelsius ||
    first.salinityPartsPerThousand !== second.salinityPartsPerThousand
  ) {
    return false
  }

  const firstSwell = first.swell ?? null
  const secondSwell = second.swell ?? null

  if (firstSwell === null || secondSwell === null) return firstSwell === secondSwell

  return (
    firstSwell.heightMeters === secondSwell.heightMeters &&
    firstSwell.periodSeconds === secondSwell.periodSeconds &&
    firstSwell.directionDegrees === secondSwell.directionDegrees
  )
}

/**
 * The zeros the GPU's fold and foam textures stand in for until its simulation draws, `layers` cascades deep.
 *
 * @internal
 */
export const createEmptyFold = (layers: number): DataArrayTexture => {
  const fold = new DataArrayTexture(new Uint16Array(4 * layers), 1, 1, layers)

  fold.format = RGBAFormat
  fold.type = HalfFloatType
  // The GPU's sampling, which shaders built before the swap keep: filtered and repeating.
  fold.wrapS = RepeatWrapping
  fold.wrapT = RepeatWrapping
  fold.minFilter = LinearFilter
  fold.magFilter = LinearFilter
  fold.generateMipmaps = false
  fold.needsUpdate = true

  return fold
}
