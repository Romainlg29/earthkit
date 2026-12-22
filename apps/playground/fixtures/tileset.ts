// A synthetic 3D Tiles tileset on the fixture terrain's summit (90°W on the equator, 3900 m), 1.1 with glTF tiles:
// a root with two lit buildings that carry properties, and three children: an unlit slab, a point cloud, splats.

/** Where the tileset stands: the frame's axes are east, north and up. */
const SUMMIT = { x: 0, y: -(6_378_137 + 3900), z: 0 }
const FLOAT = 5126
const UNSIGNED_BYTE = 5121
const UNSIGNED_INT = 5125
const ARRAY_BUFFER = 34962
const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 } as const

type AccessorType = keyof typeof COMPONENTS

type Vector = readonly [number, number, number]

/** Collects a glTF's binary data, and writes the `.glb`. */
class GlbWriter {
  protected readonly accessors: Record<string, unknown>[] = []
  protected readonly views: { byteOffset: number; bytes: Uint8Array; target?: number }[] = []
  protected byteLength = 0

  view(data: Float32Array | Uint32Array | Uint8Array, target?: number): number {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)

    this.views.push({ byteOffset: this.byteLength, bytes, target })
    this.byteLength += Math.ceil(bytes.byteLength / 8) * 8

    return this.views.length - 1
  }

  accessor(data: Float32Array | Uint32Array | Uint8Array, type: AccessorType, extra: Record<string, unknown> = {}): number {
    const componentType = data instanceof Float32Array ? FLOAT : data instanceof Uint32Array ? UNSIGNED_INT : UNSIGNED_BYTE

    this.accessors.push({ bufferView: this.view(data, ARRAY_BUFFER), componentType, count: data.length / COMPONENTS[type], type, ...extra })

    return this.accessors.length - 1
  }

  /** Positions are given east, north, up; glTF's y axis is up. */
  positions(eastNorthUp: readonly Vector[]): number {
    const points = eastNorthUp.map(([east, north, up]) => [east, up, -north])
    const extreme = (pick: (...values: number[]) => number): number[] => [0, 1, 2].map(axis => pick(...points.map(point => point[axis] ?? 0)))

    return this.accessor(new Float32Array(points.flat()), 'VEC3', { min: extreme(Math.min), max: extreme(Math.max) })
  }

  write(gltf: Record<string, unknown>): Uint8Array {
    const json = {
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      accessors: this.accessors,
      bufferViews: this.views.map(({ byteOffset, bytes, target }) => ({ buffer: 0, byteOffset, byteLength: bytes.byteLength, target })),
      buffers: [{ byteLength: this.byteLength }],
      ...gltf,
    }
    const text = new TextEncoder().encode(JSON.stringify(json))
    const jsonLength = Math.ceil(text.byteLength / 4) * 4
    const glb = new Uint8Array(28 + jsonLength + this.byteLength)
    const header = new DataView(glb.buffer)

    glb.fill(0x20, 20, 20 + jsonLength)
    glb.set(text, 20)

    for (const [index, value] of [0x46546c67, 2, glb.byteLength, jsonLength, 0x4e4f534a].entries()) header.setUint32(index * 4, value, true)

    header.setUint32(20 + jsonLength, this.byteLength, true)
    header.setUint32(24 + jsonLength, 0x004e4942, true)
    for (const { byteOffset, bytes } of this.views) glb.set(bytes, 28 + jsonLength + byteOffset)

    return glb
  }
}

interface Box {
  center: Vector
  size: Vector
}

/** The faces of a box as two triangles each, with flat normals, wound outwards. */
const boxTriangles = ({ center, size }: Box): { positions: Vector[]; normals: Vector[] } => {
  const positions: Vector[] = []
  const normals: Vector[] = []

  for (const axis of [0, 1, 2]) {
    for (const side of [-1, 1]) {
      const [first, second] = [(axis + 1) % 3, (axis + 2) % 3]
      const corner = (across: number, along: number): Vector => {
        const point = [...center] as [number, number, number]

        point[axis] = center[axis]! + (side * size[axis]!) / 2
        point[first] = center[first]! + (across * side * size[first]!) / 2
        point[second] = center[second]! + (along * size[second]!) / 2

        return point
      }
      const normal: [number, number, number] = [0, 0, 0]

      normal[axis] = side
      positions.push(corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, -1), corner(1, 1), corner(-1, 1))
      normals.push(normal, normal, normal, normal, normal, normal)
    }
  }

  return { positions, normals }
}

/** The buildings' names and heights, as the metadata's property table and the browser checks read them. */
const BUILDINGS = [
  { name: 'Tower', heightMeters: 80, box: { center: [0, 0, 40], size: [40, 40, 80] } },
  { name: 'Hall', heightMeters: 20, box: { center: [0, 90, 10], size: [100, 40, 20] } },
] as const satisfies readonly { name: string; heightMeters: number; box: Box }[]

const buildings = (): Uint8Array => {
  const glb = new GlbWriter()
  const triangles = BUILDINGS.map(({ box }) => boxTriangles(box))
  const normals = triangles.flatMap(part => part.normals).flatMap(([east, north, up]) => [east, up, -north])
  const featureIds = triangles.flatMap(({ positions }, building) => positions.map(() => building))
  const names = new TextEncoder().encode(BUILDINGS.map(({ name }) => name).join(''))
  const nameOffsets = new Uint32Array([
    0,
    ...BUILDINGS.map((building, index) => BUILDINGS.slice(0, index + 1).reduce((length, { name }) => length + name.length, 0)),
  ])
  const attributes = {
    POSITION: glb.positions(triangles.flatMap(part => part.positions)),
    NORMAL: glb.accessor(new Float32Array(normals), 'VEC3'),
    _FEATURE_ID_0: glb.accessor(new Float32Array(featureIds), 'SCALAR'),
  }
  const properties = {
    name: { values: glb.view(names), stringOffsets: glb.view(nameOffsets) },
    heightMeters: { values: glb.view(new Float32Array(BUILDINGS.map(({ heightMeters }) => heightMeters))) },
  }

  return glb.write({
    extensionsUsed: ['EXT_mesh_features', 'EXT_structural_metadata'],
    extensions: {
      EXT_structural_metadata: {
        schema: {
          id: 'fixture',
          classes: { building: { properties: { name: { type: 'STRING' }, heightMeters: { type: 'SCALAR', componentType: 'FLOAT32' } } } },
        },
        propertyTables: [{ class: 'building', count: BUILDINGS.length, properties }],
      },
    },
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.6, 0.12, 0.08, 1], metallicFactor: 0, roughnessFactor: 0.9 } }],
    meshes: [
      {
        primitives: [
          {
            attributes,
            material: 0,
            extensions: { EXT_mesh_features: { featureIds: [{ featureCount: BUILDINGS.length, attribute: 0, propertyTable: 0 }] } },
          },
        ],
      },
    ],
  })
}

const slab = (): Uint8Array => {
  const glb = new GlbWriter()
  const { positions } = boxTriangles({ center: [-120, 0, 15], size: [60, 60, 30] })

  return glb.write({
    extensionsUsed: ['KHR_materials_unlit'],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.6, 0, 0.6, 1] }, extensions: { KHR_materials_unlit: {} } }],
    meshes: [{ primitives: [{ attributes: { POSITION: glb.positions(positions) }, material: 0 }] }],
  })
}

/** A square wall of `count` × `count` places facing south, `spacing` metres apart. */
const wall = (east: number, count: number, spacing: number): Vector[] =>
  Array.from({ length: count * count }, (unused, index) => [east + ((index % count) - count / 2) * spacing, 0, 2 + Math.floor(index / count) * spacing])

const points = (): Uint8Array => {
  const glb = new GlbWriter()
  const positions = wall(110, 40, 1.5)
  const colors = new Uint8Array(positions.flatMap(() => [20, 60, 230, 255]))
  const attributes = { POSITION: glb.positions(positions), COLOR_0: glb.accessor(colors, 'VEC4', { normalized: true }) }

  return glb.write({ meshes: [{ primitives: [{ attributes, mode: 0 }] }] })
}

/** Round orange splats, wide enough to add up to a solid wall, in plain accessors (no SPZ). */
const splats = (): Uint8Array => {
  const glb = new GlbWriter()
  const positions = wall(200, 16, 3)
  const repeat = (...values: number[]): Float32Array => new Float32Array(positions.flatMap(() => values))
  // The first spherical harmonic's basis: a colour is 0.5 + 0.2821 × the coefficient.
  const coefficient = (color: number): number => (color - 0.5) / 0.28209479177387814
  const attributes = {
    POSITION: glb.positions(positions),
    'KHR_gaussian_splatting:ROTATION': glb.accessor(repeat(0, 0, 0, 1), 'VEC4'),
    'KHR_gaussian_splatting:SCALE': glb.accessor(repeat(1.6, 1.6, 1.6), 'VEC3'),
    'KHR_gaussian_splatting:OPACITY': glb.accessor(repeat(0.98), 'SCALAR'),
    'KHR_gaussian_splatting:SH_DEGREE_0_COEF_0': glb.accessor(repeat(coefficient(0.95), coefficient(0.5), coefficient(0.05)), 'VEC3'),
  }
  const splatting = { kernel: 'ellipse', colorSpace: 'srgb_rec709_display', projection: 'perspective', sortingMethod: 'cameraDistance' }

  return glb.write({
    extensionsUsed: ['KHR_gaussian_splatting'],
    meshes: [{ primitives: [{ attributes, mode: 0, extensions: { KHR_gaussian_splatting: splatting } }] }],
  })
}

const box = (center: Vector, halfSize: Vector): number[] => [...center, halfSize[0], 0, 0, 0, halfSize[1], 0, 0, 0, halfSize[2]]

/** The `tileset.json`. */
export const tilesetJson = () => ({
  asset: { version: '1.1', copyright: 'Fixture survey' },
  geometricError: 500,
  root: {
    // East, north and up at the summit, as columns.
    transform: [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, SUMMIT.x, SUMMIT.y, SUMMIT.z, 1],
    boundingVolume: { box: box([25, 40, 40], [200, 80, 45]) },
    geometricError: 200,
    refine: 'ADD',
    content: { uri: 'buildings.glb' },
    children: [
      { boundingVolume: { box: box([-120, 0, 15], [30, 30, 15]) }, geometricError: 0, content: { uri: 'slab.glb' } },
      { boundingVolume: { box: box([110, 0, 32], [32, 2, 32]) }, geometricError: 0, content: { uri: 'points.glb' } },
      { boundingVolume: { box: box([200, 0, 25], [28, 3, 28]) }, geometricError: 0, content: { uri: 'splats.glb' } },
    ],
  },
})

const TILES = new Map([
  ['buildings', buildings],
  ['slab', slab],
  ['points', points],
  ['splats', splats],
])

/** A tile of the tileset by name, or null for a name it does not have. */
export const tilesetTile = (name: string): Uint8Array | null => TILES.get(name)?.() ?? null
