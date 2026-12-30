import { interleavedGradientNoise, lightWithAtmospherePerPixel } from '@earthkit/globe/nodes'
import { DoubleSide } from 'three'
import {
  abs,
  asin,
  atan,
  attribute,
  clamp,
  cos,
  cross,
  exp2,
  float,
  floor,
  Fn,
  fract,
  If,
  max,
  min,
  modelViewMatrix,
  modelWorldMatrix,
  normalize,
  sin,
  positionGeometry,
  positionLocal,
  pow,
  select,
  smoothstep,
  transformNormalToView,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial, type Node, type NodeMaterial } from 'three/webgpu'

import { gridPositionNode, sampleView, viewBasisNode, viewDirectionNode, type ScatterImpostor } from './impostor.js'

// The materials a scatter draws its objects with: each a clone of the app's, faded and swayed per object.

/**
 *
 */
export type FloatUniform = Node<'float'> & { value: number }

/** Per object, for an impostor: the object's +y axis (unit, xyz) and its scale (w), in the tile mesh's frame. */
export const IMPOSTOR_UP_ATTRIBUTE = 'scatterImpostorUp'
/** Per object, for an impostor: the object's +x axis (unit), in the tile mesh's frame. */
export const IMPOSTOR_RIGHT_ATTRIBUTE = 'scatterImpostorRight'
/** Per object, for an impostor: the object's +z axis (unit), in the tile mesh's frame. */
export const IMPOSTOR_FORWARD_ATTRIBUTE = 'scatterImpostorForward'
/** A switch distance standing for none: past any distance drawn. */
export const NO_SWITCH_METERS = 1e12

/** The per-instance attribute the material reads: the object's origin in the tile mesh's frame (xyz) and its rank (w). */
export const INSTANCE_ATTRIBUTE = 'scatterInstance'
/** Tiles kept, out of view, with their objects placed, so panning back does not place them again. */
/** Per object, for its contact shadow: the ground's normal under it (unit, xyz) and its scale (w), in the tile mesh's frame. */
export const GROUND_ATTRIBUTE = 'scatterGround'
/** Per object, for its contact shadow: where the ground is from its origin, in the tile mesh's frame (xyz), and mesh units per metre (w). */
export const GROUND_OFFSET_ATTRIBUTE = 'scatterGroundOffset'

/** A level's distance band: switch distances as uniforms (so other distances build the same shader), and which it has. */
export interface LevelBand {
  readonly start: FloatUniform | null
  readonly end: FloatUniform | null
}

/** The distances shared by every level's material. */
export interface FadeUniforms {
  readonly fullDensityDistance: Node<'float'>
  readonly maximumDistance: Node<'float'>
  readonly thinningCompensation: Node<'float'>
  readonly crossfade: Node<'float'>
  readonly wind: WindUniforms
}

/** The wind sway's settings, as uniforms shared by a scatter's materials. */
export interface WindUniforms {
  /** The largest lean, in radians (0: off). */
  readonly lean: Node<'float'>
  /** The direction the wind blows towards: its cosine (north) and sine (east). */
  readonly north: Node<'float'>
  readonly east: Node<'float'>
  /** Where the sway is in its cycle, in radians: advanced on the CPU each frame, so a change of frequency never jumps. */
  readonly phase: Node<'float'>
}

/** The sphere gusts are measured on, in metres. */
const EARTH_RADIUS_METERS = 6_371_000

/** How far apart gusts roll across the objects, in metres. */
const GUST_LENGTH_METERS = 45

/**
 * How far a vertex of an object moves in the wind, in the tile mesh's frame (zero while the lean is 0, behind a
 * uniform branch): along the wind's direction on the ground, by its height above the object's base times the lean,
 * which sways between 0.35 and 1 of the largest lean in gusts rolling downwind, each object a little out of step. With
 * `stillFrom` (where impostors take over), the lean fades out before it, impostors being drawn upright.
 */
const windOffset = (origin: Node<'vec3'>, base: Node<'vec3'>, uniforms: FadeUniforms, stillFrom: Node<'float'> | null): Node<'vec3'> => {
  const wind = uniforms.wind

  return Fn(() => {
    const offset = vec3(0, 0, 0).toVar()

    If(wind.lean.greaterThan(0), () => {
      // The ground's up, north and east at the object, in the world (the earth's centre at its origin); east from the
      // x axis at the poles, where the polar axis is up.
      const world = modelWorldMatrix.mul(vec4(origin, 1)).xyz
      const up = normalize(world)
      const pole = select(abs(up.z).greaterThan(0.9999), vec3(1, 0, 0), vec3(0, 0, 1))
      const east = normalize(cross(pole, up))
      const north = cross(up, east)
      const towardsWorld = north.mul(wind.north).add(east.mul(wind.east))
      // Directions into the mesh's frame: the transpose undoes its rotation (and, normalised, a uniform scale).
      const toMesh = modelWorldMatrix.transpose()
      const towards = normalize(toMesh.mul(vec4(towardsWorld, 0)).xyz)
      const upInMesh = normalize(toMesh.mul(vec4(up, 0)).xyz)
      const height = max(base.sub(origin).dot(upInMesh), 0)
      // Gusts: fronts square to the wind, GUST_LENGTH_METERS apart, measured on the globe from latitude and longitude.
      const latitude = asin(clamp(up.z, -1, 1))
      const longitude = atan(up.y, up.x)
      const alongWind = latitude
        .mul(wind.north)
        .add(longitude.mul(cos(latitude)).mul(wind.east))
        .mul(EARTH_RADIUS_METERS / GUST_LENGTH_METERS)
      const ownPhase = fract(origin.dot(vec3(0.0713, 0.0519, 0.0617)).mul(17.13))
      const phase = fract(alongWind)
        .add(ownPhase.mul(0.15))
        .mul(Math.PI * 2)
      const sway = sin(wind.phase.sub(phase))
      let lean: Node<'float'> = wind.lean

      if (stillFrom !== null) {
        const distance = modelViewMatrix.mul(vec4(origin, 1)).xyz.length()

        lean = lean.mul(float(1).sub(smoothstep(stillFrom.mul(0.6), stillFrom.mul(float(1).sub(uniforms.crossfade.mul(0.5))), distance))) as Node<'float'>
      }

      offset.assign(towards.mul(height.mul(lean).mul(sway.mul(0.325).add(0.675))))
    })

    return offset
  })() as Node<'vec3'>
}

/**
 * The size each object is drawn at, as a share of its own (0 hides it), and the mask of the pixels it shows on: it shrinks
 * to nothing over the last quarter of its own distance (`fullDensityDistance · 2^rank`, at most `maximumDistance`) and
 * grows past the full density distance by `(distance / fullDensityDistance)^thinningCompensation`. A level of detail shows
 * only in its band, crossfaded with its neighbours by a dither (the farther level on the pixels whose noise is below how far
 * through the crossfade the object is, the nearer on the others); out of its band an object collapses to a point.
 */
const objectFade = (
  origin: Node<'vec3'>,
  rank: Node<'float'>,
  uniforms: FadeUniforms,
  band: LevelBand | null,
): { size: Node<'float'>; mask: Node<'bool'> | null } => {
  const { fullDensityDistance, maximumDistance, thinningCompensation, crossfade } = uniforms
  const distance = modelViewMatrix.mul(vec4(origin, 1)).xyz.length()
  const reach = min(fullDensityDistance.mul(exp2(rank)), maximumDistance)
  let fade: Node<'float'> = float(1).sub(smoothstep(reach.mul(0.75), reach, distance))
  const growth = pow(max(distance.div(fullDensityDistance), 1), thinningCompensation)
  let mask: Node<'bool'> | null = null

  if (band !== null && (band.start !== null || band.end !== null)) {
    // How far each object is through the crossfade into this level (1: fully in) and out of it (1: fully out).
    const through = (switchDistance: Node<'float'>): Node<'float'> => {
      const width = max(crossfade.mul(switchDistance), 1e-3)

      return clamp(distance.sub(switchDistance.sub(width.mul(0.5))).div(width), 0, 1) as Node<'float'>
    }
    const into = band.start !== null ? through(band.start) : float(1)
    const outOf = band.end !== null ? through(band.end) : float(0)

    fade = fade.mul(select(into.greaterThan(0).and(outOf.lessThan(1)), float(1), float(0))) as Node<'float'>
    const blend = varying(vec2(into, outOf), 'scatterLevelBlend')
    // Per pixel, shifted per object (the same for its levels) so neighbours do not share one pattern.
    const hash = fract(origin.dot(vec3(0.1031, 0.103, 0.0973)).mul(43.7585))
    const noise = fract(interleavedGradientNoise().add(varying(hash, 'scatterLevelHash')))

    mask = noise.lessThan(blend.x).and(noise.greaterThanEqual(blend.y)) as Node<'bool'>
  }

  return { size: fade.mul(growth) as Node<'float'>, mask }
}

/** A level of detail's distance band, and where impostors take over (the sway fades out before it), for `createFadingMaterial`. */
export interface FadingBand {
  band: LevelBand
  stillFrom: Node<'float'> | null
}

/**
 * Internal: a clone of `source` (or a matte vertex-coloured material) drawn at its `objectFade`.
 * @internal
 */
export const createFadingMaterial = (
  source: NodeMaterial | undefined,
  vertexColors: boolean,
  uniforms: FadeUniforms,
  banding: FadingBand | null = null,
): NodeMaterial => {
  const band = banding?.band ?? null
  const stillFrom = banding?.stillFrom ?? null
  const material = source?.clone() ?? new MeshStandardNodeMaterial({ vertexColors, roughness: 0.9, metalness: 0 })
  const instance = attribute(INSTANCE_ATTRIBUTE, 'vec4')
  const origin = instance.xyz
  // After instancing (three assigns `positionNode` past it): in the tile mesh's frame.
  const base = (material.positionNode ?? positionLocal) as Node<'vec3'>
  const { size, mask } = objectFade(origin, instance.w, uniforms, band)

  if (mask !== null) material.maskNode = material.maskNode === null ? mask : mask.and(material.maskNode as Node<'bool'>)

  const placed = origin.add(base.sub(origin).mul(size))

  material.positionNode = placed.add(windOffset(origin, placed, uniforms, stillFrom))

  return material
}

/**
 * Internal: the material of an impostor level: one quad per object facing the camera, its colour and normal blended from the
 * four baked views nearest the direction the object is seen from (in its own frame, so headings and tilts hold), each
 * view reprojected onto the quad, lit like the object (a `MeshStandardNodeMaterial` with the source's roughness and
 * metalness).
 * @internal
 */
export const createImpostorMaterial = (impostor: ScatterImpostor, source: NodeMaterial | undefined, uniforms: FadeUniforms, band: LevelBand): NodeMaterial => {
  const standard = source as (NodeMaterial & { roughness?: number; metalness?: number }) | undefined
  // Its fourteen varyings leave the atmosphere's light too few interpolants to look it up per vertex.
  const material = lightWithAtmospherePerPixel(
    new MeshStandardNodeMaterial({ roughness: standard?.roughness ?? 0.9, metalness: standard?.metalness ?? 0, side: DoubleSide }),
  )
  const frames = impostor.framesPerSide
  const instance = attribute(INSTANCE_ATTRIBUTE, 'vec4')
  const origin = instance.xyz
  const upAndScale = attribute(IMPOSTOR_UP_ATTRIBUTE, 'vec4')
  const objectY = upAndScale.xyz
  const objectZ = attribute(IMPOSTOR_FORWARD_ATTRIBUTE, 'vec3')
  // Its own +x, not Y × Z: a mirrored surface mesh mirrors the object too.
  const objectX = attribute(IMPOSTOR_RIGHT_ATTRIBUTE, 'vec3')
  const { size, mask } = objectFade(origin, instance.w, uniforms, band)
  const scale = upAndScale.w.mul(size)
  const toTile = (local: Node<'vec3'>): Node<'vec3'> => objectX.mul(local.x).add(objectY.mul(local.y)).add(objectZ.mul(local.z)) as Node<'vec3'>
  const centerOffset = vec3(impostor.center.x, impostor.center.y, impostor.center.z)
  const center = origin.add(toTile(centerOffset).mul(scale))
  // Towards the camera in the tile mesh's frame, from the model-view matrix: Rᵀ applied to the centre's view position,
  // negated (the matrix is a rotation and a translation; only its rotation matters here).
  const centerInView = modelViewMatrix.mul(vec4(center, 1)).xyz
  const toCamera = normalize(modelViewMatrix.transpose().mul(vec4(centerInView.negate(), 0)).xyz)
  // The direction seen from in the object's own frame, never below its horizon (the views stop there).
  const seen = normalize(vec3(toCamera.dot(objectX), max(toCamera.dot(objectY), 0.001), toCamera.dot(objectZ)))
  const [quadRight, quadUp] = viewBasisNode(seen)
  const corner = positionGeometry.xy
  const offset = quadRight.mul(corner.x).add(quadUp.mul(corner.y)).mul(impostor.viewRadius)

  material.positionNode = center.add(toTile(offset).mul(scale))
  // The four views around the direction, and where this corner falls on each.
  const grid = gridPositionNode(seen, frames)
  const cell = clamp(floor(grid), 0, frames - 2)
  const weight = grid.sub(cell)
  const cells = [vec2(0, 0), vec2(1, 0), vec2(0, 1), vec2(1, 1)].map(step => cell.add(step))
  const local = cells.map(each => {
    const [right, up] = viewBasisNode(viewDirectionNode(each, frames))

    return vec2(offset.dot(right), offset.dot(up))
      .div(impostor.viewRadius * 2)
      .add(0.5)
  })
  const cellVarying = varying(vec4(cell, weight), 'scatterImpostorCell')
  const localFirst = varying(vec4(local[0]!, local[1]!), 'scatterImpostorLocalFirst')
  const localSecond = varying(vec4(local[2]!, local[3]!), 'scatterImpostorLocalSecond')
  const axisX = varying(objectX, 'scatterImpostorX')
  const axisY = varying(objectY, 'scatterImpostorY')
  const axisZ = varying(objectZ, 'scatterImpostorZ')
  const fragmentCell = cellVarying.xy
  const fx = cellVarying.z
  const fy = cellVarying.w
  const weights = [float(1).sub(fx).mul(float(1).sub(fy)), fx.mul(float(1).sub(fy)), float(1).sub(fx).mul(fy), fx.mul(fy)]
  const locals = [localFirst.xy, localFirst.zw, localSecond.xy, localSecond.zw].map(each => clamp(each, 0, 1))
  let color: Node<'vec4'> = vec4(0) as Node<'vec4'>
  let normal: Node<'vec4'> = vec4(0) as Node<'vec4'>

  for (let index = 0; index < 4; index++) {
    const at = fragmentCell.add(cells[index]!.sub(cell)) as Node<'vec2'>

    color = color.add(sampleView(impostor, impostor.colorTexture, at, locals[index]!).mul(weights[index]!)) as Node<'vec4'>
    normal = normal.add(sampleView(impostor, impostor.normalTexture, at, locals[index]!).mul(weights[index]!)) as Node<'vec4'>
  }

  // The atlases are premultiplied by coverage (cleared to transparent black): divide it out.
  const coverage = max(color.w, 1e-4)

  material.colorNode = color.xyz.div(coverage)
  const objectNormal = normalize(normal.xyz.div(max(normal.w, 1e-4)).mul(2).sub(1))

  material.normalNode = transformNormalToView(axisX.mul(objectNormal.x).add(axisY.mul(objectNormal.y)).add(axisZ.mul(objectNormal.z)))
  const covered = color.w.greaterThan(0.5)

  material.maskNode = mask === null ? covered : covered.and(mask)

  return material
}

/**
 * Internal: the material of the contact shadows: a disc per object lying on the ground under it (its normal there), a little
 * above it to stay in front, dark under it and soft to its edge, shrinking with the object as it fades, and
 * faded out over the last quarter of `distance`. Transparent, writing no depth.
 * @internal
 */
export const createContactShadowMaterial = (
  objectRadius: number,
  uniforms: FadeUniforms,
  shadow: { opacity: Node<'float'>; radius: Node<'float'>; distance: Node<'float'> },
): NodeMaterial => {
  const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, color: 0x000000 })
  const instance = attribute(INSTANCE_ATTRIBUTE, 'vec4')
  const ground = attribute(GROUND_ATTRIBUTE, 'vec4')
  const normal = normalize(ground.xyz)
  const { size } = objectFade(instance.xyz, instance.w, uniforms, null)
  const groundOffset = attribute(GROUND_OFFSET_ATTRIBUTE, 'vec4')
  const center = instance.xyz.add(groundOffset.xyz)
  const distance = modelViewMatrix.mul(vec4(center, 1)).xyz.length()
  // Two axes on the ground, from whichever world axis is least along the normal.
  const helper = select(abs(normal.y).lessThan(0.9), vec3(0, 1, 0), vec3(1, 0, 0))
  const tangent = normalize(cross(helper, normal))
  const bitangent = cross(normal, tangent)
  const corner = positionGeometry.xy
  // A uniform, not a constant: the shader is the same for every geometry and scatter (one pipeline).
  const radius = shadow.radius.mul(uniform(objectRadius)).mul(ground.w).mul(size)
  // Lifted off the ground by a little more with distance, so depth precision keeps it in front.
  const lift = distance.mul(0.002).add(0.03).mul(groundOffset.w)

  material.positionNode = center.add(normal.mul(lift)).add(tangent.mul(corner.x).add(bitangent.mul(corner.y)).mul(radius))
  const fromCenter = varying(corner, 'scatterShadowCorner').length()
  // Full over the inner third (mostly under the object), soft out to the edge.
  const falloff = float(1).sub(smoothstep(0.35, 1, fromCenter))
  const fade = float(1).sub(smoothstep(shadow.distance.mul(0.75), shadow.distance, varying(distance, 'scatterShadowDistance')))

  material.opacityNode = falloff.mul(shadow.opacity).mul(fade)

  return material
}
