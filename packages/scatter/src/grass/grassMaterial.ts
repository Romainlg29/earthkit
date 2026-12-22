import { DoubleSide, InstancedBufferGeometry, Float32BufferAttribute, InstancedBufferAttribute, DynamicDrawUsage, Sphere, Vector3 } from 'three'
import {
  attribute,
  cos,
  cross,
  dot,
  exp2,
  float,
  Fn,
  int,
  length,
  Loop,
  max,
  min,
  mix,
  normalize,
  pow,
  select,
  sin,
  smoothstep,
  step,
  transformNormalToView,
  uint,
  varyingProperty,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { MeshStandardNodeMaterial, type Node } from 'three/webgpu'

import { GRASS_CHUNK_BLADES, GRASS_CHUNK_CAPACITY, GRASS_SPLIT_SIDES } from './GrassChunks.js'
import type { GrassGroundMap } from './GrassGroundMap.js'
import { grassColorNode, type GrassNodes } from './meadowShading.js'

/** Per vertex: the blade's cell in its chunk (x, y), the side of the blade (z: -1, 1, 0 the tip) and the height along it (w). */
export const GRASS_VERTEX_ATTRIBUTE = 'grassVertex'
/** Per instance, a chunk: its corner in cells of the finest level from the origin (x, y) and its level (z). */
export const GRASS_CHUNK_ATTRIBUTE = 'grassChunk'
/** The distance over which blades double their width as they thin out, metres. */
const WIDENING_METERS = 9
/** How deep a root goes into the ground, metres, so none floats over a crease the ground map smooths. */
const ROOT_DEPTH_METERS = 0.03

/**
 * A chunk's blades: `GRASS_CHUNK_BLADES` a side, each of `segments` quads narrowing to a tip.
 *
 * @internal
 */
export const createGrassGeometry = (segments: number): InstancedBufferGeometry => {
  const vertices: number[] = []
  const indices: number[] = []

  for (let row = 0; row < GRASS_CHUNK_BLADES; row++) {
    for (let column = 0; column < GRASS_CHUNK_BLADES; column++) {
      const first = vertices.length / 4

      for (let segment = 0; segment < segments; segment++) {
        const along = segment / segments

        vertices.push(column, row, -1, along, column, row, 1, along)
        const corner = first + segment * 2

        if (segment < segments - 1) indices.push(corner, corner + 1, corner + 2, corner + 1, corner + 3, corner + 2)
        else indices.push(corner, corner + 1, corner + 2)
      }

      vertices.push(column, row, 0, 1)
    }
  }

  const geometry = new InstancedBufferGeometry()
  const chunks = new InstancedBufferAttribute(new Float32Array(GRASS_CHUNK_CAPACITY * 3), 3)

  chunks.setUsage(DynamicDrawUsage)
  geometry.setAttribute(GRASS_VERTEX_ATTRIBUTE, new Float32BufferAttribute(vertices, 4))
  // three needs a position to draw at all; the vertex shader places every vertex itself.
  geometry.setAttribute('position', new Float32BufferAttribute(new Float32Array((vertices.length / 4) * 3), 3))
  geometry.setAttribute(GRASS_CHUNK_ATTRIBUTE, chunks)
  geometry.setIndex(indices)
  geometry.instanceCount = 0
  geometry.boundingSphere = new Sphere(new Vector3(), Infinity)

  return geometry
}

/** `value * constant`, wrapping, on the bits. */
const multiply = (value: Node<'uint'>, constant: number): Node<'uint'> => value.mul(uint(constant >>> 0)) as unknown as Node<'uint'>

/** 32 random bits of a cell, the same on every GPU. */
const hashCell = (column: Node<'int'>, row: Node<'int'>, salt: Node<'uint'>): Node<'uint'> => {
  let hash = multiply(uint(column), 0x9e3779b1)
    .bitXor(multiply(uint(row), 0x85ebca77))
    .bitXor(salt) as unknown as Node<'uint'>

  hash = hash.bitXor(hash.shiftRight(uint(15))) as unknown as Node<'uint'>
  hash = multiply(hash, 0x85ebca6b)
  hash = hash.bitXor(hash.shiftRight(uint(13))) as unknown as Node<'uint'>
  hash = multiply(hash, 0xc2b2ae35)

  return hash.bitXor(hash.shiftRight(uint(16))) as unknown as Node<'uint'>
}

/** Eight of a hash's bits, from 0 to 1. */
const byte = (hash: Node<'uint'>, index: number): Node<'float'> =>
  float(hash.shiftRight(uint(index * 8)).bitAnd(uint(255))).div(255) as unknown as Node<'float'>

/** The blade a vertex belongs to: its cell of the finest level, and whether the next level keeps it. */
interface Blade {
  column: Node<'int'>
  row: Node<'int'>
  /** 1 when the level above keeps this blade, 0 when it is one of the three it leaves out. */
  survives: Node<'float'>
  level: Node<'float'>
}

/**
 * The blade of a chunk's cell. A level draws one blade in four of the level below it, picked by a hash of its own cell, so
 * the blades left are ones that stood there all along; the picks are followed down to the finest level.
 */
const bladeNode = ({ uniforms }: GrassNodes): Blade => {
  const vertex = attribute(GRASS_VERTEX_ATTRIBUTE, 'vec4')
  const chunk = attribute(GRASS_CHUNK_ATTRIBUTE, 'vec3')
  const level = int(chunk.z.add(0.5))
  const pick = (column: Node<'int'>, row: Node<'int'>, at: Node<'int'>): Node<'uint'> =>
    hashCell(column, row, multiply(uint(at), 0xc2b2ae3d).bitXor(uniforms.seed) as unknown as Node<'uint'>)
  // A chunk starts on a whole cell of its own level.
  const cellOf = (origin: Node<'float'>, offset: Node<'float'>, cell: Node<'float'>): Node<'int'> =>
    int(origin.add(offset).div(exp2(chunk.z)).add(cell).round()) as unknown as Node<'int'>
  const column = cellOf(uniforms.origin.x, chunk.x, vertex.x).toVar()
  const row = cellOf(uniforms.origin.y, chunk.y, vertex.y).toVar()
  const above = pick(
    column.shiftRight(int(1)) as unknown as Node<'int'>,
    row.shiftRight(int(1)) as unknown as Node<'int'>,
    level.add(1) as unknown as Node<'int'>,
  )
  const kept = int(above.bitAnd(uint(1)))
    .equal(column.bitAnd(int(1)))
    .and(int(above.shiftRight(uint(1)).bitAnd(uint(1))).equal(row.bitAnd(int(1))))
  const survives = select(kept, float(1), float(0)).toVar()

  Loop({ start: int(0), end: level, type: 'int', condition: '<' }, ({ i }) => {
    const hash = pick(column, row, level.sub(i) as unknown as Node<'int'>).toVar()

    column.assign(column.mul(2).add(int(hash.bitAnd(uint(1)))))
    row.assign(row.mul(2).add(int(hash.shiftRight(uint(1)).bitAnd(uint(1)))))
  })

  return { column, row, survives: survives as unknown as Node<'float'>, level: chunk.z as unknown as Node<'float'> }
}

type Float = Node<'float'>
type Vector2Node = Node<'vec2'>

/** Where a blade stands and how high, this frame. */
interface StandingBlade {
  /** Eight random bits each of the blade's look. */
  look: Node<'uint'>
  /** Its root, metres from the chunks' origin. */
  root: Vector2Node
  distance: Float
  /** The ground under it (`GrassGroundMap.sample`): its height, the growth there and its normal's tilt. */
  surface: Node<'vec4'>
  patches: Vector2Node
  gust: Float
  height: Float
}

/** Stands a vertex's blade on the ground: lower as it thins out, where less grass grows, and by its own chance. */
const standBlade = (nodes: GrassNodes, ground: GrassGroundMap): StandingBlade => {
  const { uniforms, pattern } = nodes
  const { column, row, survives, level } = bladeNode(nodes)
  const place = hashCell(column, row, uniforms.seed).toVar()
  const look = hashCell(row, column, uniforms.seed.bitXor(uint(0x5bd1e995)) as unknown as Node<'uint'>).toVar()
  const jitter = vec2(byte(place, 0), byte(place, 1))
  const root = vec2(float(column).sub(uniforms.origin.x), float(row).sub(uniforms.origin.y)).add(jitter).mul(uniforms.spacing).toVar()
  // The distance the chunks were picked by (`GrassChunks.visit`): a blade is gone before a level without it takes over.
  const distance = length(vec3(root.sub(uniforms.camera.xy), uniforms.camera.z)).toVar()
  const nextLevel = exp2(level.add(1))
    .mul(uniforms.spacing)
    .mul(GRASS_CHUNK_BLADES * GRASS_SPLIT_SIDES)
  const leaving = float(1).sub(smoothstep(nextLevel.mul(byte(place, 2).mul(0.3).add(0.5)), nextLevel.mul(0.95), distance))
  const ending = float(1).sub(smoothstep(uniforms.distance.mul(byte(place, 2).mul(0.2).add(0.65)), uniforms.distance.mul(0.98), distance))
  const surface = ground.sample(root as unknown as Node<'vec2'>).toVar()
  // Where less grass grows fewer blades stand, and shorter ones.
  const grows = step(byte(place, 3).mul(0.98).add(0.01), surface.y).mul(surface.y.mul(0.5).add(0.5))
  const plane = root.add(uniforms.origin.mul(uniforms.spacing)) as unknown as Node<'vec2'>
  const patches = pattern.patches(plane).toVar()
  const gust = pattern.gusts(plane).toVar()
  const tall = float(1).sub(uniforms.heightVariation.mul(byte(look, 0).mul(0.6).add(float(1).sub(patches.x).mul(0.4))))
  const height = uniforms.height
    .mul(tall)
    .mul(mix(leaving, float(1), survives))
    .mul(ending)
    .mul(grows)
    .toVar()

  return { look, root, distance, surface, patches, gust, height } as unknown as StandingBlade
}

/** How a blade bends: which way, how far over (radians), and the way its face looks at rest. */
interface BladeBend {
  facing: Vector2Node
  towards: Vector2Node
  angle: Float
}

const bendBlade = ({ uniforms }: GrassNodes, { look, gust }: StandingBlade): BladeBend => {
  // A lean of its own, and the wind's: steady, stronger in a gust, with a flutter.
  const heading = byte(look, 1).mul(Math.PI * 2)
  const facing = vec2(cos(heading), sin(heading)).toVar()
  const strength = uniforms.wind.z.mul(gust.mul(gust).mul(0.85).add(0.15))
  const flutter = sin(uniforms.flutter.add(byte(look, 2).mul(Math.PI * 2)))
    .mul(uniforms.wind.z)
    .mul(0.1)
  const lean = facing.mul(byte(look, 3).mul(0.45).add(0.12)).add(uniforms.wind.xy.mul(strength.add(flutter)))
  const angle = min(length(lean), 1.35).toVar()
  const towards = lean.div(max(length(lean), 1e-4)).toVar()

  return { facing, towards, angle } as unknown as BladeBend
}

/** A vertex of a bent blade: across it, along it, and where it is from the camera. */
interface BladeVertex {
  side: Vector2Node
  /** Which side of the blade: -1, 1, or 0 at the tip. */
  edge: Float
  along: Float
}

const bladeNormal = ({ uniforms }: GrassNodes, blade: StandingBlade, { towards, angle }: BladeBend, { side, edge, along }: BladeVertex): Node<'vec3'> => {
  const { root, surface, distance } = blade
  // Mostly the ground's normal, so the meadow takes the light as one and thin blades lit from behind stay bright; the
  // blade's own, turned to the camera and rounded across its width, for the rest.
  const rise = normalize(
    vec3(
      towards.mul(sin(angle)).mul(along.mul(2)),
      float(1)
        .sub(float(1).sub(cos(angle)).mul(along.mul(2)))
        .max(0.05),
    ),
  )
  const face = cross(vec3(side, 0), rise).toVar()
  const toCamera = vec3(uniforms.camera.xy.sub(root), uniforms.camera.z)
  const turned = face.mul(select(dot(face, toCamera).lessThan(0), float(-1), float(1))).add(vec3(side.mul(edge).mul(0.45), 0))
  const groundNormal = vec3(surface.zw, max(float(1).sub(dot(surface.zw, surface.zw)), 0).sqrt())
  const blend = smoothstep(3, 50, distance).mul(0.22).add(0.75)

  return normalize(mix(normalize(turned), groundNormal, blend)) as unknown as Node<'vec3'>
}

/**
 * Internal: the blades' material: a vertex shader that stands each blade on the ground map, sizes it by its distance, and
 * bends it in the wind, and a lit colour from root to tip. One material for both of the grass's draws.
 * @internal
 */
export const createGrassMaterial = (nodes: GrassNodes, ground: GrassGroundMap): MeshStandardNodeMaterial => {
  const { uniforms } = nodes
  const material = new MeshStandardNodeMaterial({ roughness: 0.9, metalness: 0, side: DoubleSide })
  const normalVarying = varyingProperty('vec3', 'vGrassNormal')
  /** The height along the blade, the patches (fine, broad) and the gust. */
  const lookVarying = varyingProperty('vec4', 'vGrassLook')

  material.name = 'Grass'
  material.positionNode = Fn(() => {
    const vertex = attribute(GRASS_VERTEX_ATTRIBUTE, 'vec4')
    const blade = standBlade(nodes, ground)
    const bend = bendBlade(nodes, blade)
    const { root, distance, surface, patches, gust, height } = blade
    const { facing, towards, angle } = bend
    const along = vertex.w
    const outwards = height.mul(sin(angle)).mul(along.mul(along))
    const upwards = height.mul(along).mul(float(1).sub(float(1).sub(cos(angle)).mul(along)))

    // Blades turn some of their face to the camera, so none thins to a line, and widen as their neighbours leave.
    const view = root.sub(uniforms.camera.xy)
    const across = vec2(view.y.negate(), view.x).div(max(length(view), 0.05))
    const own = vec2(facing.y.negate(), facing.x)
    const side = normalize(own.add(across.mul(select(dot(own, across).lessThan(0), float(-0.7), float(0.7))))).toVar()
    const width = max(uniforms.width.mul(distance.div(WIDENING_METERS).add(1)), distance.mul(uniforms.pixel)).mul(step(1e-3, height))
    const halfWidth = width.mul(0.5).mul(pow(float(1).sub(along), 0.7))
    const base = vec3(root, surface.x.sub(ROOT_DEPTH_METERS))
    const local = base
      .add(vec3(side.mul(vertex.z).mul(halfWidth), 0))
      .add(vec3(towards.mul(outwards), upwards))
      .toVar()

    const normal = bladeNormal(nodes, blade, bend, { side, edge: vertex.z, along } as unknown as BladeVertex)

    normalVarying.assign(transformNormalToView(normal as never))
    lookVarying.assign(vec4(along, patches, gust) as never)

    return local
  })() as unknown as Node<'vec3'>

  material.normalNode = normalize(normalVarying) as unknown as Node<'vec3'>
  // Little light reaches the roots between the blades: darker than their colour alone.
  const occlusion = smoothstep(0, 0.5, lookVarying.x).mul(0.4).add(0.6)

  material.colorNode = grassColorNode(nodes, {
    along: lookVarying.x as unknown as Node<'float'>,
    patches: lookVarying.yz as unknown as Node<'vec2'>,
    gust: lookVarying.w as unknown as Node<'float'>,
  }).mul(occlusion) as unknown as Node<'vec3'>

  return material
}
