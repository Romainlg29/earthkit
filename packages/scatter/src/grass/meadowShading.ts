import { terrainElevationMeters, terrainFlatMorph, terrainSlopeDegrees, terrainWaterMask, type GroundPlane } from '@earthkit/globe/nodes'
import { type TerrainShadingDefinition } from '@earthkit/globe/plugin'
import { float, max, mix, positionView, saturate, smoothstep, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'

import type { GrassCoverage } from './GrassCoverage.js'
import type { GrassPattern } from './grassNoise.js'
import type { GrassUniforms } from './grassUniforms.js'

/** The soft edge of the slope limits, degrees. */
const SLOPE_SOFT_EDGE_DEGREES = 4
/** How bright the ground under the blades is, against their roots: little light reaches it. */
const GROUND_UNDER_BLADES = 0.75
/** The height along a blade whose colour the meadow takes from afar: mostly tips show. */
const CANOPY_HEIGHT = 0.72
/** How much brighter the blades a gust lays over look, showing their faces to the sky. */
const GUST_SHEEN = 0.35

/** What the grass's shaders share (`Grass` makes it). */
export interface GrassNodes {
  uniforms: GrassUniforms
  pattern: GrassPattern
  coverage: GrassCoverage
  plane: GroundPlane
}

/**
 * How much grass grows at a fragment of the terrain, 0 to 1: its slope, elevation and water, and the coverage maps.
 *
 * @internal
 */
export const grassGrowthNode = ({ uniforms, coverage }: GrassNodes, plane: Node<'vec2'>): Node<'float'> => {
  const { limits } = uniforms
  const slope = terrainSlopeDegrees
  // Flat ground has no slope under the least one's soft edge: a minimum of 0 leaves it whole.
  const gentle = smoothstep(limits.x.sub(SLOPE_SOFT_EDGE_DEGREES), limits.x, slope)
  const steep = float(1).sub(smoothstep(limits.y, limits.y.add(SLOPE_SOFT_EDGE_DEGREES), slope))
  const low = smoothstep(limits.z.sub(0.5), limits.z.add(0.5), terrainElevationMeters)
  const high = float(1).sub(smoothstep(limits.w.sub(0.5), limits.w.add(0.5), terrainElevationMeters))
  const dryLand = float(1).sub(saturate(terrainWaterMask.mul(2)))

  return max(gentle.mul(steep).mul(low).mul(high).mul(dryLand).mul(coverage.weight(plane)), 0) as unknown as Node<'float'>
}

/** What a blade's colour, or the canopy's, is made from: all 0 to 1. */
export interface GrassColorInputs {
  /** The height along the blade: 0 the root, 1 the tip. */
  along: Node<'float'>
  patches: Node<'vec2'>
  gust: Node<'float'>
}

/**
 * The colour of the grass at a height along the blades: from root to tip, turned dry by patches, brightened by a gust.
 *
 * @internal
 */
export const grassColorNode = ({ uniforms }: GrassNodes, { along, patches, gust }: GrassColorInputs): Node<'vec3'> => {
  const mixed = patches.x.mul(0.45).add(patches.y.mul(0.55))
  // `dryness` 0 leaves no patch dry, 1 every one.
  const dry = smoothstep(float(1).sub(uniforms.dryness).sub(0.12), float(1).sub(uniforms.dryness).add(0.12), mixed).mul(smoothstep(0, 0.02, uniforms.dryness))
  const tip = mix(uniforms.tip, uniforms.dry, dry)
  const shade = patches.x.mul(0.35).add(0.82)
  const sheen = gust.mul(uniforms.wind.z.min(1)).mul(along).mul(GUST_SHEEN).add(1)

  return mix(uniforms.root, tip, along).mul(shade).mul(sheen) as unknown as Node<'vec3'>
}

/**
 * The terrain shading of the meadow from afar: past the last blade the ground wears the canopy's colour, its patches and
 * the gusts crossing it; under the blades near the camera it is dark, as little light reaches it.
 *
 * @internal
 */
export const createMeadowShading = (name: string, nodes: GrassNodes): TerrainShadingDefinition => {
  return {
    name,
    shade: ({ color, roughness }) => {
      const { uniforms, pattern, plane } = nodes
      const point = plane.fragment().xy as unknown as Node<'vec2'>
      const distance = positionView.length()
      const fade = float(1).sub(smoothstep(uniforms.meadowDistance.mul(0.5), max(uniforms.meadowDistance, 1), distance))
      const away = smoothstep(uniforms.distance.mul(0.02), uniforms.distance.mul(0.4), distance)
      // Between the blades no imagery shows: `meadowOpacity` is for the meadow past them.
      const opacity = mix(uniforms.meadowOpacity.greaterThan(0).select(float(1), float(0)), uniforms.meadowOpacity, away)
      const weight = grassGrowthNode(nodes, point).mul(opacity).mul(fade).mul(float(1).sub(terrainFlatMorph))
      // Gusts and tufts finer than a pixel would shimmer: they give way to their mean.
      const detail = float(1).sub(smoothstep(400, 1600, distance))
      const patches = pattern.patches(point)
      const canopy = grassColorNode(nodes, {
        along: float(CANOPY_HEIGHT) as unknown as Node<'float'>,
        patches: vec4(mix(float(0.5), patches.x, detail), patches.y, 0, 0).xy as unknown as Node<'vec2'>,
        gust: mix(float(0.5), pattern.gusts(point), detail) as unknown as Node<'float'>,
      })
      const ground = mix(uniforms.root.mul(GROUND_UNDER_BLADES), canopy, away)

      return {
        color: vec4(mix(color.rgb, ground, weight), color.a) as unknown as Node<'vec4'>,
        roughness: mix(roughness, float(0.95), weight) as unknown as Node<'float'>,
      }
    },
  }
}
