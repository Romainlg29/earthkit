import { InterleavedBufferAttribute, Matrix4, Vector2, type BufferGeometry, type InstancedInterleavedBuffer } from 'three'
import {
  attribute,
  cameraNear,
  cameraProjectionMatrix,
  clamp,
  float,
  fract,
  max,
  min,
  mix,
  positionGeometry,
  select,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { MeshBasicNodeMaterial, type Node, type UniformNode } from 'three/webgpu'

/** Floats per segment: two ends on the globe with their values, two on the flat map with the width and phase, two colours. */
export const LINE_SEGMENT_STRIDE = 24

type FloatUniform = UniformNode<'float', number>

/**
 * The uniforms of a line material, set by `GeographicLines`.
 *
 * @internal
 */
export interface GeographicLineUniforms {
  /** From the globe's origin, and the flat map's, to the camera's view. */
  globeToView: UniformNode<'mat4', Matrix4>
  flatToView: UniformNode<'mat4', Matrix4>
  morph: FloatUniform
  viewportPixels: UniformNode<'vec2', Vector2>
  luminance: FloatUniform
  opacity: FloatUniform
  depthBias: FloatUniform
  windowStart: FloatUniform
  windowEnd: FloatUniform
  /** 1 to fade from the window's start to its end, 0 for one opacity all along. */
  windowFade: FloatUniform
  /** 0 without pulses. */
  pulsePeriod: FloatUniform
  pulseLength: FloatUniform
  pulsePhase: FloatUniform
  pulseBaseOpacity: FloatUniform
}

/** Wide enough for every value: no window. */
export const NO_WINDOW = 1e30

/** @internal */
export const createGeographicLineUniforms = (): GeographicLineUniforms => ({
  globeToView: uniform(new Matrix4()) as UniformNode<'mat4', Matrix4>,
  flatToView: uniform(new Matrix4()) as UniformNode<'mat4', Matrix4>,
  morph: uniform(0),
  viewportPixels: uniform(new Vector2(1, 1)) as UniformNode<'vec2', Vector2>,
  luminance: uniform(1),
  opacity: uniform(1),
  depthBias: uniform(0),
  windowStart: uniform(-NO_WINDOW),
  windowEnd: uniform(NO_WINDOW),
  windowFade: uniform(0),
  pulsePeriod: uniform(0),
  pulseLength: uniform(0.3),
  pulsePhase: uniform(0),
  pulseBaseOpacity: uniform(0.25),
})

/** The attributes of a segment, four floats each, in the order they lie in the shared buffer. */
const SEGMENT_ATTRIBUTES = ['segmentStartGlobe', 'segmentEndGlobe', 'segmentStartFlat', 'segmentEndFlat', 'segmentStartColor', 'segmentEndColor'] as const

/**
 * Gives a geometry the segments of `buffer`, one per instance.
 *
 * @internal
 */
export const setSegmentAttributes = (geometry: BufferGeometry, buffer: InstancedInterleavedBuffer): void => {
  for (const [index, name] of SEGMENT_ATTRIBUTES.entries()) geometry.setAttribute(name, new InterleavedBufferAttribute(buffer, 4, index * 4))
}

/** How strong a pulse is at `value` along a line: a head that fades to its tail, repeated every period. */
const pulseStrength = (value: Node<'float'>, phase: Node<'float'>, uniforms: GeographicLineUniforms): Node<'float'> => {
  const { pulsePeriod, pulseLength, pulsePhase, pulseBaseOpacity } = uniforms
  // 0 at a pulse's head, growing towards its tail.
  const behind = fract(pulsePhase.add(phase).sub(value.div(max(pulsePeriod, 1e-6))))
  const pulse = clamp(float(1).sub(behind.div(max(pulseLength, 1e-3))), 0, 1)

  return select(pulsePeriod.greaterThan(0), mix(pulseBaseOpacity, 1, pulse), 1) as unknown as Node<'float'>
}

/**
 * The material of `GeographicLines`: each instance is a segment turned into a screen-space ribbon, cut to the window of
 * values, morphed between the globe and the flat map. The mesh is drawn with the camera's own matrix, so the position
 * node gives view space, and the passes that override the material (the translucent pass's depth) place it the same.
 *
 * @internal
 */
export const createGeographicLineMaterial = (uniforms: GeographicLineUniforms): MeshBasicNodeMaterial => {
  const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false })
  const read = (name: (typeof SEGMENT_ATTRIBUTES)[number]) => attribute<'vec4'>(name, 'vec4')
  const startGlobe = read('segmentStartGlobe')
  const endGlobe = read('segmentEndGlobe')
  const startFlat = read('segmentStartFlat')
  const endFlat = read('segmentEndFlat')
  const startColor = read('segmentStartColor')
  const endColor = read('segmentEndColor')
  const { globeToView, flatToView, morph, windowStart, windowEnd } = uniforms
  const toView = (globe: Node<'vec4'>, flat: Node<'vec4'>) =>
    mix(globeToView.mul(vec4(globe.xyz, 1)).xyz, flatToView.mul(vec4(flat.xyz, 1)).xyz, morph) as unknown as Node<'vec3'>
  const startView = toView(startGlobe, startFlat).toVar()
  const endView = toView(endGlobe, endFlat).toVar()

  // Cut to the window: a segment outside it collapses to a point.
  const span = endGlobe.w.sub(startGlobe.w)
  const safeSpan = select(span.abs().lessThan(1e-6), 1e-6, span) as unknown as Node<'float'>
  const from = clamp(windowStart.sub(startGlobe.w).div(safeSpan), 0, 1)
  const to = clamp(windowEnd.sub(startGlobe.w).div(safeSpan), 0, 1)

  // Cut at the near plane, so an end behind the camera does not turn over.
  const nearZ = cameraNear.negate().mul(1.01)
  const alongNear = clamp(nearZ.sub(startView.z).div(minimumMagnitude(endView.z.sub(startView.z))), 0, 1)
  const first = max(from, select(startView.z.greaterThan(nearZ), alongNear, 0)).toVar()
  const last = max(first, min(to, select(endView.z.greaterThan(nearZ), alongNear, 1))).toVar()
  const hidden = last.lessThanEqual(first).or(startView.z.greaterThan(nearZ).and(endView.z.greaterThan(nearZ)))

  const firstView = mix(startView, endView, first).toVar()
  const lastView = mix(startView, endView, last).toVar()
  // `x` runs along the segment (0 to 1) and `y` across it (-1 to 1).
  const along = positionGeometry.x
  const share = mix(first, last, along)
  const projection = cameraProjectionMatrix as unknown as { element(index: number): Node<'vec4'> }
  const scale = vec2(projection.element(0).x, projection.element(1).y)
  const toPixels = (view: Node<'vec3'>) => view.xy.mul(scale).div(view.z.negate()).mul(uniforms.viewportPixels).mul(0.5)
  const delta = toPixels(lastView as unknown as Node<'vec3'>).sub(toPixels(firstView as unknown as Node<'vec3'>))
  const direction = delta.div(max(delta.length(), 1e-6))
  const width = startFlat.w
  const halfWidth = width.mul(0.5)
  // A pixel more on each side for the soft edge.
  const across = positionGeometry.y.mul(halfWidth.add(1))
  const center = mix(firstView, lastView, along)
  const offset = vec2(direction.y.negate(), direction.x).mul(across).div(uniforms.viewportPixels).mul(2).mul(center.z.negate()).div(scale)
  // Drawn a little nearer, along the ray through the pixel: over the ground it lies on, in the same place on the screen.
  const ribbon = vec3(center.xy.add(offset), center.z).mul(float(1).sub(uniforms.depthBias))

  material.positionNode = select(hidden, vec3(0, 0, 1), ribbon) as unknown as Node<'vec3'>

  const value = varying(mix(startGlobe.w, endGlobe.w, share)) as unknown as Node<'float'>
  const color = varying(mix(startColor, endColor, share)) as unknown as Node<'vec4'>
  const edge = varying(across) as unknown as Node<'float'>
  const edgeWidth = varying(halfWidth) as unknown as Node<'float'>
  const coverage = clamp(edgeWidth.sub(edge.abs()).add(0.5), 0, 1)
  const faded = mix(1, clamp(value.sub(windowStart).div(max(windowEnd.sub(windowStart), 1e-6)), 0, 1), uniforms.windowFade)
  const pulses = pulseStrength(value, varying(endFlat.w) as unknown as Node<'float'>, uniforms)

  material.colorNode = color.rgb.mul(uniforms.luminance) as unknown as Node<'vec3'>
  material.opacityNode = color.a.mul(coverage).mul(faded).mul(pulses).mul(uniforms.opacity) as unknown as Node<'float'>

  return material
}

/** A divisor kept away from 0, with its sign. */
const minimumMagnitude = (value: Node<'float'>): Node<'float'> => select(value.abs().lessThan(1e-6), 1e-6, value) as unknown as Node<'float'>
