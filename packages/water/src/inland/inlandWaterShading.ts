import { terrainFlatMorph, type GroundPlane } from '@earthkit/globe/nodes'
import type { TerrainShadingDefinition } from '@earthkit/globe/plugin'
import type { Color, DataArrayTexture, DataTexture, Vector2, Vector3 } from 'three'
import { cameraViewMatrix, dot, exp, float, Fn, fwidth, If, int, length, max, min, mix, saturate, smoothstep, step, texture, vec2, vec3, vec4 } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import { FLOW_BANK_TEXELS, FLOW_MAP_SIZE, FLOW_MAXIMUM_SPEED } from './flowField.js'
import type { FlowMapLevel } from './FlowMapLevel.js'
import { RIPPLE_MAXIMUM_SLOPE } from './rippleTexture.js'

/** Metres the ripples' texture spans, for the large and the small ones. */
const LARGE_RIPPLES_METERS = 19
const SMALL_RIPPLES_METERS = 5.3

/** Seconds a patch of ripples is carried along before it starts again, unseen, while the other phase shows. */
export const FLOW_PHASE_SECONDS = 6
/** Slope of the ripples at strength 1: on still water per m/s of wind, on flowing water per m/s of speed. */
const RIPPLE_SLOPE_PER_WIND = 0.012
const RIPPLE_SLOPE_PER_SPEED = 0.045
const RIPPLE_MAXIMUM = 0.22
/** How rough still water looks with no ripples drawn: a mirror would show single pixels of the sun. */
const WATER_LEAST_ROUGHNESS = 0.09
const WHITE_WATER = 0.75
/** The drop along the flow, metres per metre, where white water starts and where it covers the river. */
const RAPIDS_START = 0.03
const RAPIDS_FULL = 0.18

/** What the shading reads, all uniforms and textures of `InlandWater`. */
export interface InlandWaterNodes {
  plane: GroundPlane
  /** From the sharpest to the widest. */
  levels: readonly FlowMapLevel[]
  /** The levels' maps, a layer each. */
  map: DataArrayTexture
  ripples: DataTexture
  deepColor: UniformNode<'color', Color>
  bedColor: UniformNode<'color', Color>
  attenuation: UniformNode<'vec3', Vector3>
  bankSlope: UniformNode<'float', number>
  maximumDepth: UniformNode<'float', number>
  opacity: UniformNode<'float', number>
  rippleStrength: UniformNode<'float', number>
  rapids: UniformNode<'float', number>
  flowSpeedFactor: UniformNode<'float', number>
  /** How far the wind's ripples have come, metres east and north, and its speed (metres per second). */
  windOffset: UniformNode<'vec2', Vector2>
  windSpeed: UniformNode<'float', number>
  /** Seconds, wrapped at a whole number of `FLOW_PHASE_SECONDS`. */
  time: UniformNode<'float', number>
}

/** The water at a fragment. */
interface FlowSample {
  /** How much of the pixel is water, 0 to 1. */
  cover: Node<'float'>
  /** Metres to the nearest bank, as far as the map knows. */
  bank: Node<'float'>
  /** The flow on the plane, metres per second. */
  flow: Node<'vec2'>
}

/** Reads the sharpest map holding the fragment: its bank distance (texels, metres) and its flow. */
const sampleFlow = ({ levels, map, flowSpeedFactor }: InlandWaterNodes, point: Node<'vec2'>): FlowSample => {
  const packed = Fn(() => {
    const place = vec2(0).toVar()
    const layer = int(0).toVar()
    const metersPerTexel = float(1).toVar()
    const found = float(0).toVar()

    for (const level of levels) {
      const local = point.sub(level.rectangle.xy).div(max(level.rectangle.zw, vec2(1e-3)))
      const inside = step(max(local.x.abs(), local.y.abs()), 1 - 2 / FLOW_MAP_SIZE).mul(step(1e-3, level.rectangle.z))

      If(found.lessThan(0.5).and(inside.greaterThan(0.5)), () => {
        place.assign(local.mul(0.5).add(0.5))
        layer.assign(level.layer)
        metersPerTexel.assign(level.metersPerTexel)
        found.assign(1)
      })
    }

    const result = texture(map, place).depth(layer).level(float(0)).toVar()
    const bankTexels = result.x.sub(0.5).mul(FLOW_BANK_TEXELS * 2)
    const cover = saturate(bankTexels.add(0.5)).mul(found)
    const speed = result.w.mul(FLOW_MAXIMUM_SPEED).mul(flowSpeedFactor)
    const direction = result.yz.sub(128 / 255).mul(255 / 127)
    const flow = direction.div(max(length(direction), 1)).mul(speed)

    return vec4(cover, max(bankTexels.mul(metersPerTexel), 0), flow)
  })().toVar()

  return { cover: packed.x, bank: packed.y, flow: packed.zw } as unknown as FlowSample
}

/** The ripples' slope (xy) and height (z) at a point of the plane, from a texture spanning `meters`. */
const rippleAt = (ripples: DataTexture, point: Node<'vec2'>, meters: number): Node<'vec3'> => {
  const texel = texture(ripples, point.div(meters)).xyz.sub(0.5).mul(2)

  return vec3(texel.xy.mul(RIPPLE_MAXIMUM_SLOPE), texel.z) as unknown as Node<'vec3'>
}

/**
 * Ripples carried by the flow: two phases of the texture, each pulled along for a few seconds and brought back while the
 * other shows (Vlachos 2010), so that a flow turning along the river never tears the pattern.
 */
const flowingRipples = ({ ripples, time }: InlandWaterNodes, point: Node<'vec2'>, flow: Node<'vec2'>): Node<'vec3'> => {
  const turn = time.div(FLOW_PHASE_SECONDS)
  const first = turn.fract()
  const second = turn.add(0.5).fract()
  const secondShare = first.mul(2).sub(1).abs()
  const at = (phase: typeof first, offset: number) => {
    const carried = point.sub(flow.mul(phase.sub(0.5)).mul(FLOW_PHASE_SECONDS)).add(offset) as unknown as Node<'vec2'>

    return rippleAt(ripples, carried, LARGE_RIPPLES_METERS)
      .add(rippleAt(ripples, carried, SMALL_RIPPLES_METERS))
      .mul(0.7)
  }

  return mix(at(first, 0), at(second, 7.7), secondShare) as unknown as Node<'vec3'>
}

/** Ripples the wind drives over still water. */
const windRipples = ({ ripples, windOffset }: InlandWaterNodes, point: Node<'vec2'>): Node<'vec3'> => {
  const near = rippleAt(ripples, point.sub(windOffset) as unknown as Node<'vec2'>, SMALL_RIPPLES_METERS)
  const wide = rippleAt(ripples, point.yx.sub(windOffset.yx.mul(0.6)) as unknown as Node<'vec2'>, LARGE_RIPPLES_METERS)

  return near.add(vec3(wide.y, wide.x, wide.z)).mul(0.7) as unknown as Node<'vec3'>
}

/** A direction on the plane in view space. */
const toView = (world: UniformNode<'vec3', Vector3>): Node<'vec3'> => cameraViewMatrix.mul(vec4(world, 0)).xyz as unknown as Node<'vec3'>

/**
 * The terrain shading of rivers and lakes: over the ground wherever the flow maps hold water, the water's colour deepening
 * from the banks, ripples carried by the flow and the wind, and white water where the bed drops.
 *
 * @internal
 */
export const createInlandWaterShading = (name: string, nodes: InlandWaterNodes, order: number): TerrainShadingDefinition => {
  return {
    name,
    order,
    shade: ({ color, roughness, metalness, normal }) => {
      const { plane } = nodes
      const point = plane.fragment().xy.toVar() as unknown as Node<'vec2'>
      const { cover, bank, flow } = sampleFlow(nodes, point)
      const weight = cover.mul(nodes.opacity).mul(float(1).sub(terrainFlatMorph))
      const speed = length(flow)
      const flowing = saturate(speed.mul(4))
      const ripple = mix(windRipples(nodes, point), flowingRipples(nodes, point, flow), flowing).toVar()
      // The water lies level; what the ground's own normal tells is how the bed drops along the flow.
      const up = toView(plane.up)
      const east = toView(plane.east)
      const north = toView(plane.north)
      const upward = max(dot(normal, up), 0.2)
      const drop = dot(normal, east)
        .mul(flow.x)
        .add(dot(normal, north).mul(flow.y))
        .div(upward.mul(max(speed, 1e-3)))
      const rapid = smoothstep(RAPIDS_START, RAPIDS_FULL, drop).mul(flowing).mul(nodes.rapids)
      const steepness = min(nodes.windSpeed.mul(RIPPLE_SLOPE_PER_WIND).add(speed.mul(RIPPLE_SLOPE_PER_SPEED)).add(rapid.mul(0.12)), RIPPLE_MAXIMUM)
        .mul(nodes.rippleStrength)
        // Still at the very bank, where the water is a film.
        .mul(smoothstep(0, 1.5, bank).mul(0.8).add(0.2))
      const slope = ripple.xy.mul(steepness)
      const surface = up
        .sub(east.mul(slope.x))
        .sub(north.mul(slope.y))
        // A falling river leans with its bed.
        .add(normal.mul(rapid.mul(0.6)))
        .normalize()
      const depth = min(bank.mul(nodes.bankSlope), nodes.maximumDepth)
      const throughWater = exp(nodes.attenuation.mul(depth).mul(-2))
      const body = mix(nodes.deepColor, nodes.bedColor, throughWater)
      const foam = saturate(
        rapid.mul(1.3).sub(
          float(0.55)
            .sub(ripple.z.mul(0.9))
            .max(0)
            .mul(float(1).sub(rapid.mul(0.6))),
        ),
      )
      const water = mix(body, vec3(WHITE_WATER), foam)
      // Ripples finer than a pixel no longer tilt it: they widen its highlight instead (`steepness` as its slope).
      const footprint = max(fwidth(point.x), fwidth(point.y))
      const unresolved = smoothstep(0.1, 3, footprint).mul(steepness)
      const gloss = mix(max(unresolved.mul(1.4).sqrt(), WATER_LEAST_ROUGHNESS), float(0.8), foam)

      return {
        color: vec4(mix(color.rgb, water, weight), color.a) as unknown as Node<'vec4'>,
        roughness: mix(roughness, gloss, weight) as unknown as Node<'float'>,
        metalness: mix(metalness, float(0), weight) as unknown as Node<'float'>,
        normal: mix(normal, surface, weight).normalize() as unknown as Node<'vec3'>,
      }
    },
  }
}
