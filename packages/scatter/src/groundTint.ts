import { terrainElevationMeters, terrainFlatMorph, terrainSlopeDegrees } from '@earthkit/globe/nodes'
import { type TerrainShadingDefinition } from '@earthkit/globe/plugin'
import { Color } from 'three'
import { atan, cos, float, floor, Fn, int, mix, positionView, positionWorld, smoothstep, sqrt, uint, uniform, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'

import { EARTH_MEAN_RADIUS_METERS } from './placement/seededBlocks.js'

/** The seed salt of the procedural patches (`placementTask.ts`), so the tint falls on the same patches. */
export const PATCH_SEED_SALT = 0x2545f491
/** The soft edge of the slope limits, in degrees (`placementTask.ts`). */
const SLOPE_SOFT_EDGE_DEGREES = 2.5
/** The first eccentricity squared of WGS84, for the geodetic latitude of a point near the surface. */
const ECCENTRICITY_SQUARED = 0.00669437999014

/** The uniforms a ground tint reads: what `Scatter` updates on `setSettings`, without rebuilding the terrain's shaders. */
export interface GroundTintUniforms {
  /** The tint's colour, linear. */
  color: Node<'vec3'> & { value: Color }
  /** How much it covers the ground under full patches, 0 to 1 (0 turns it off). */
  opacity: Node<'float'> & { value: number }
  /** The density's share, 0 to 1 (a constant `density`; 0.75 for an expression). */
  density: Node<'float'> & { value: number }
  coverage: Node<'float'> & { value: number }
  /** Twice the patch size, in metres: one noise cell (see `patchWeight`). */
  noiseCellMeters: Node<'float'> & { value: number }
  /** The seed of the patches, `seed ^ PATCH_SEED_SALT`, as an unsigned integer. */
  patchSeed: Node<'uint'> & { value: number }
  minimumSlope: Node<'float'> & { value: number }
  maximumSlope: Node<'float'> & { value: number }
  minimumElevation: Node<'float'> & { value: number }
  maximumElevation: Node<'float'> & { value: number }
  /** Where the tint starts and is full, in metres from the camera: over the distances the objects thin out. */
  fadeStart: Node<'float'> & { value: number }
  fadeEnd: Node<'float'> & { value: number }
}

/**
 * Internal: the uniforms of a ground tint, all off (opacity 0) until `Scatter` sets them from its settings.
 * @example
 * // no-check
 * const uniforms = createGroundTintUniforms()
 * uniforms.opacity.value = 0.6
 */
export const createGroundTintUniforms = (): GroundTintUniforms => {
  return {
    color: uniform(new Color()) as unknown as GroundTintUniforms['color'],
    opacity: uniform(0) as GroundTintUniforms['opacity'],
    density: uniform(1) as GroundTintUniforms['density'],
    coverage: uniform(0.5) as GroundTintUniforms['coverage'],
    noiseCellMeters: uniform(1400) as GroundTintUniforms['noiseCellMeters'],
    patchSeed: uniform(0, 'uint') as unknown as GroundTintUniforms['patchSeed'],
    minimumSlope: uniform(0) as GroundTintUniforms['minimumSlope'],
    maximumSlope: uniform(35) as GroundTintUniforms['maximumSlope'],
    minimumElevation: uniform(1) as GroundTintUniforms['minimumElevation'],
    maximumElevation: uniform(2200) as GroundTintUniforms['maximumElevation'],
    fadeStart: uniform(3000) as GroundTintUniforms['fadeStart'],
    fadeEnd: uniform(6000) as GroundTintUniforms['fadeEnd'],
  }
}

/** `Math.imul(value, constant)` in TSL: unsigned multiplication wraps the same. */
const multiply = (value: Node<'uint'>, constant: number): Node<'uint'> => value.mul(uint(constant >>> 0)) as Node<'uint'>

/**
 * `hashIntegers` (`placement.ts`) in TSL, on the integers' bits, for a constant `fourth`: its product is folded on the CPU,
 * so no shader multiplies two constants (an overflowing constant expression some WGSL compilers reject).
 */
const hashIntegersNode = (first: Node<'uint'>, second: Node<'uint'>, third: Node<'uint'>, fourth: number): Node<'uint'> => {
  let hash = multiply(first, 0x9e3779b1)
    .bitXor(multiply(second, 0x85ebca77))
    .bitXor(multiply(third, 0xc2b2ae3d))
    .bitXor(uint(Math.imul(fourth | 0, 0x27d4eb2f) >>> 0)) as Node<'uint'>

  hash = hash.bitXor(hash.shiftRight(uint(16))) as Node<'uint'>
  hash = multiply(hash, 0x85ebca6b)
  hash = hash.bitXor(hash.shiftRight(uint(13))) as Node<'uint'>
  hash = multiply(hash, 0xc2b2ae35)

  return hash.bitXor(hash.shiftRight(uint(16))) as Node<'uint'>
}

/** `cellRandom` (`placement.ts`) in TSL, for the salt of the patches' noise (11). */
const cellRandomNode = (column: Node<'int'>, row: Node<'int'>, seed: Node<'uint'>, salt: number): Node<'float'> => {
  const seedPart = seed.add(uint(Math.imul(salt, 0x632be5ab) >>> 0)) as Node<'uint'>

  return float(hashIntegersNode(uint(column), uint(row), seedPart, salt ^ 0x5bd1e995)).div(4_294_967_296) as Node<'float'>
}

/** `valueNoise` (`placement.ts`) in TSL. */
const valueNoiseNode = Fn(([x, y, seed]: [Node<'float'>, Node<'float'>, Node<'uint'>]) => {
  const column = int(floor(x))
  const row = int(floor(y))
  const fractionX = x.sub(floor(x))
  const fractionY = y.sub(floor(y))
  const smoothX = fractionX.mul(fractionX).mul(float(3).sub(fractionX.mul(2)))
  const smoothY = fractionY.mul(fractionY).mul(float(3).sub(fractionY.mul(2)))
  const v00 = cellRandomNode(column, row, seed, 11)
  const v10 = cellRandomNode(column.add(1), row, seed, 11)
  const v01 = cellRandomNode(column, row.add(1), seed, 11)
  const v11 = cellRandomNode(column.add(1), row.add(1), seed, 11)

  return mix(mix(v00, v10, smoothX), mix(v01, v11, smoothX), smoothY)
}) as unknown as (x: Node<'float'>, y: Node<'float'>, seed: Node<'uint'>) => Node<'float'>

/**
 * `patchWeight` (`placement.ts`) in TSL, at a point given in radians: 1 inside a patch, 0 outside, the same patches
 * the scatter places its objects in.
 */
const patchWeightNode = (longitude: Node<'float'>, latitude: Node<'float'>, uniforms: GroundTintUniforms): Node<'float'> => {
  const x = longitude.mul(cos(latitude)).mul(EARTH_MEAN_RADIUS_METERS).div(uniforms.noiseCellMeters)
  const y = latitude.mul(EARTH_MEAN_RADIUS_METERS).div(uniforms.noiseCellMeters)
  const seed = uniforms.patchSeed
  const noise = valueNoiseNode(x, y, seed)
    .mul(0.7)
    .add(valueNoiseNode(x.mul(2.03).add(17.1), y.mul(2.03).sub(5.3), seed).mul(0.2))
    .add(valueNoiseNode(x.mul(4.11).sub(3.7), y.mul(4.11).add(9.2), seed).mul(0.1))
  const threshold = float(0.5).add(float(0.5).sub(uniforms.coverage).mul(0.5))
  const weight = smoothstep(threshold.sub(0.02), threshold.add(0.02), noise)

  return uniforms.coverage.greaterThanEqual(1).select(float(1), uniforms.coverage.lessThanEqual(0).select(float(0), weight)) as Node<'float'>
}

/**
 * Internal: a terrain shading tinting the ground where a scatter's objects would stand, past the distances where they thin out:
 * the procedural patches, the slope and elevation limits and the density, faded in from `fadeStart` to `fadeEnd`, so
 * woods still read as woods to the horizon. Off on the flat map (the patches are measured on the globe).
 * @example
 * // no-check
 * const removeTint = context.registerTerrainShading(createGroundTintShading('trees:ground-tint', createGroundTintUniforms()))
 */
export const createGroundTintShading = (name: string, uniforms: GroundTintUniforms): TerrainShadingDefinition => {
  return {
    name,
    shade: ({ color }) => {
      // The fragment's geodetic position, from its position on the globe (metres in ECEF; float precision is a metre).
      const point = positionWorld
      const horizontal = sqrt(point.x.mul(point.x).add(point.y.mul(point.y)))
      const longitude = atan(point.y, point.x)
      const latitude = atan(point.z, horizontal.mul(1 - ECCENTRICITY_SQUARED))
      const slope = terrainSlopeDegrees
      const elevation = terrainElevationMeters
      const slopeWeight = smoothstep(uniforms.minimumSlope.sub(SLOPE_SOFT_EDGE_DEGREES), uniforms.minimumSlope.add(SLOPE_SOFT_EDGE_DEGREES), slope)
        .max(uniforms.minimumSlope.lessThanEqual(0).select(float(1), float(0)))
        .mul(
          float(1)
            .sub(smoothstep(uniforms.maximumSlope.sub(SLOPE_SOFT_EDGE_DEGREES), uniforms.maximumSlope.add(SLOPE_SOFT_EDGE_DEGREES), slope))
            .max(uniforms.maximumSlope.greaterThanEqual(90).select(float(1), float(0))),
        )
      const elevationWeight = elevation
        .greaterThanEqual(uniforms.minimumElevation)
        .and(elevation.lessThanEqual(uniforms.maximumElevation))
        .select(float(1), float(0))
      const distance = positionView.length()
      const fade = smoothstep(uniforms.fadeStart, uniforms.fadeEnd, distance)
      const weight = patchWeightNode(longitude, latitude, uniforms)
        .mul(slopeWeight)
        .mul(elevationWeight)
        .mul(uniforms.density)
        .mul(uniforms.opacity)
        .mul(fade)
        .mul(float(1).sub(terrainFlatMorph))

      return { color: vec4(mix(color.xyz, uniforms.color, weight), color.w) }
    },
  }
}
