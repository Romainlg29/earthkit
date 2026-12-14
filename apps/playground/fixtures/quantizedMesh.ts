// Synthetic terrain and imagery tiles for tests and offline work: no network needed.
// Terrain: quantized-mesh-1.0, TMS geographic tiling (2 x 1 tiles at level 0), ellipsoidal heights.
// https://github.com/CesiumGS/quantized-mesh

const WGS84_A = 6378137
const WGS84_E2 = 6.69437999014e-3
const GRID = 33
const MAX = 32767

const FIXTURE_MAX_LEVEL = 14

/** A deterministic landscape: ridges up to about 4 km, sea level floor. */
export const fixtureHeightMeters = (longitudeDegrees: number, latitudeDegrees: number): number => {
  const longitudeRadians = (longitudeDegrees * Math.PI) / 180
  const latitudeRadians = (latitudeDegrees * Math.PI) / 180
  const ridges = Math.sin(longitudeRadians * 7) * Math.cos(latitudeRadians * 9) + 0.5 * Math.sin(longitudeRadians * 31 + latitudeRadians * 17)

  return Math.max(0, ridges) * 2600
}

/**
 * The water fixture: the same ridges with the sea left in, down to about −3900 m. Water is wherever it is below 0 m
 * (the tiles' water mask says so too).
 */
export const fixtureWaterHeightMeters = (longitudeDegrees: number, latitudeDegrees: number): number => {
  const longitudeRadians = (longitudeDegrees * Math.PI) / 180
  const latitudeRadians = (latitudeDegrees * Math.PI) / 180

  return (Math.sin(longitudeRadians * 7) * Math.cos(latitudeRadians * 9) + 0.5 * Math.sin(longitudeRadians * 31 + latitudeRadians * 17)) * 2600
}

const WATER_MASK_SIZE = 256

/**
 * The quantized-mesh `watermask` extension of a tile: 255 water, 0 land, sampled at pixel centres, rows from the north
 * and columns from the west; one byte when the tile is all one or the other.
 */
const waterMaskExtension = (west: number, south: number, span: number): Uint8Array => {
  const mask = new Uint8Array(WATER_MASK_SIZE * WATER_MASK_SIZE)

  for (let row = 0; row < WATER_MASK_SIZE; row++) {
    const latitude = south + span - ((row + 0.5) / WATER_MASK_SIZE) * span

    for (let column = 0; column < WATER_MASK_SIZE; column++) {
      const longitude = west + ((column + 0.5) / WATER_MASK_SIZE) * span

      mask[row * WATER_MASK_SIZE + column] = fixtureWaterHeightMeters(longitude, latitude) < 0 ? 255 : 0
    }
  }

  const uniform = mask.every(value => value === mask[0])
  const body = uniform ? mask.subarray(0, 1) : mask
  const extension = new Uint8Array(5 + body.length)
  const view = new DataView(extension.buffer)

  view.setUint8(0, 2) // extension id: water mask
  view.setUint32(1, body.length, true)
  extension.set(body, 5)

  return extension
}

const toEarthCentred = (longitudeDegrees: number, latitudeDegrees: number, heightMeters: number): [number, number, number] => {
  const longitude = (longitudeDegrees * Math.PI) / 180
  const latitude = (latitudeDegrees * Math.PI) / 180
  const radius = WGS84_A / Math.sqrt(1 - WGS84_E2 * Math.sin(latitude) ** 2)

  return [
    (radius + heightMeters) * Math.cos(latitude) * Math.cos(longitude),
    (radius + heightMeters) * Math.cos(latitude) * Math.sin(longitude),
    (radius * (1 - WGS84_E2) + heightMeters) * Math.sin(latitude),
  ]
}

const zigZag = (value: number) => ((value << 1) ^ (value >> 31)) & 0xffff

/** A tile's vertex grid: quantized columns and rows, and ellipsoidal heights, row by row from the south-west. */
const sampleGrid = (west: number, south: number, span: number, heightMeters: (longitude: number, latitude: number) => number) => {
  const us: number[] = []
  const vs: number[] = []
  const heights: number[] = []

  for (let row = 0; row < GRID; row++) {
    for (let column = 0; column < GRID; column++) {
      us.push(Math.round((column / (GRID - 1)) * MAX))
      vs.push(Math.round((row / (GRID - 1)) * MAX))
      heights.push(heightMeters(west + (column / (GRID - 1)) * span, south + (row / (GRID - 1)) * span))
    }
  }

  return { us, vs, heights }
}

/** The bounding sphere's radius around the centre: the farthest vertex. */
const boundingRadius = (
  grid: ReturnType<typeof sampleGrid>,
  center: [number, number, number],
  bounds: { west: number; south: number; span: number },
): number => {
  const { west, south, span } = bounds
  let radius = 0

  for (let index = 0; index < grid.us.length; index++) {
    const point = toEarthCentred(west + ((grid.us[index] ?? 0) / MAX) * span, south + ((grid.vs[index] ?? 0) / MAX) * span, grid.heights[index] ?? 0)

    radius = Math.max(radius, Math.hypot(point[0] - center[0], point[1] - center[1], point[2] - center[2]))
  }

  return radius
}

const gridTriangles = (): number[] => {
  const triangles: number[] = []

  for (let row = 0; row < GRID - 1; row++) {
    for (let column = 0; column < GRID - 1; column++) {
      const first = row * GRID + column
      const second = first + 1
      const third = first + GRID
      const fourth = third + 1

      triangles.push(first, second, fourth, first, fourth, third)
    }
  }

  return triangles
}

/** The vertices in order of first use, as high-water-mark encoding expects, and the triangles' indices into them. */
const reorderByFirstUse = (triangles: number[]) => {
  const remap = new Map<number, number>()
  const order: number[] = []

  for (const vertex of triangles) {
    if (!remap.has(vertex)) {
      remap.set(vertex, order.length)
      order.push(vertex)
    }
  }

  return { remap, order, indices: triangles.map(vertex => remap.get(vertex) ?? 0) }
}

/** The vertices along the west, south, east and north edges, as reordered indices. */
const edgeIndices = (remap: Map<number, number>) => {
  const west: number[] = []
  const south: number[] = []
  const east: number[] = []
  const north: number[] = []

  for (let index = 0; index < GRID; index++) {
    west.push(remap.get(index * GRID) ?? 0)
    east.push(remap.get(index * GRID + GRID - 1) ?? 0)
    south.push(remap.get(index) ?? 0)
    north.push(remap.get((GRID - 1) * GRID + index) ?? 0)
  }

  return [west, south, east, north]
}

/** A little-endian writer over a buffer: each write moves the offset on. */
class MeshWriter {
  public offset = 0
  protected readonly view: DataView

  public constructor(buffer: ArrayBuffer) {
    this.view = new DataView(buffer)
  }

  public float64(value: number): void {
    this.view.setFloat64(this.offset, value, true)
    this.offset += 8
  }

  public float32(value: number): void {
    this.view.setFloat32(this.offset, value, true)
    this.offset += 4
  }

  public uint32(value: number): void {
    this.view.setUint32(this.offset, value, true)
    this.offset += 4
  }

  public uint16(value: number): void {
    this.view.setUint16(this.offset, value, true)
    this.offset += 2
  }
}

interface MeshContents {
  center: [number, number, number]
  minHeight: number
  maxHeight: number
  radius: number
  vertexCount: number
  channels: number[][]
  order: number[]
  indices: number[]
  edges: number[][]
}

/** Header, zig-zag delta coded vertices, high-water-mark indices and edge indices, in the quantized-mesh order. */
const writeMesh = (writer: MeshWriter, mesh: MeshContents): void => {
  const { center, minHeight, maxHeight, radius, vertexCount, channels, order, indices, edges } = mesh

  for (const value of center) writer.float64(value)

  writer.float32(minHeight)
  writer.float32(maxHeight)
  for (const value of center) writer.float64(value)

  writer.float64(radius)
  for (const value of center) writer.float64(value) // horizon occlusion point: unused by 3DTilesRenderer

  writer.uint32(vertexCount)
  for (const channel of channels) {
    let previous = 0

    for (const original of order) {
      const value = channel[original] ?? 0

      writer.uint16(zigZag(value - previous))
      previous = value
    }
  }

  if (writer.offset % 2 !== 0) writer.offset += 1

  writer.uint32(indices.length / 3)
  let highest = 0

  for (const index of indices) {
    writer.uint16(highest - index)
    if (index === highest) highest++
  }

  for (const edge of edges) {
    writer.uint32(edge.length)
    for (const vertex of edge) writer.uint16(vertex)
  }
}

/** A tile of the fixture terrain; `water`: of the water fixture, with its water mask. */
export const encodeQuantizedMeshTile = (level: number, x: number, y: number, { water = false }: { water?: boolean } = {}): Uint8Array => {
  const heightMeters = water ? fixtureWaterHeightMeters : fixtureHeightMeters
  const span = 180 / 2 ** level
  const west = -180 + x * span
  const south = -90 + y * span
  const grid = sampleGrid(west, south, span, heightMeters)
  const minHeight = Math.min(...grid.heights)
  const maxHeight = Math.max(...grid.heights, minHeight + 1)
  const normalizedHeights = grid.heights.map(height => Math.round(((height - minHeight) / (maxHeight - minHeight)) * MAX))
  const center = toEarthCentred(west + span / 2, south + span / 2, (minHeight + maxHeight) / 2)
  const radius = boundingRadius(grid, center, { west, south, span })
  const { remap, order, indices } = reorderByFirstUse(gridTriangles())
  const vertexCount = order.length
  const size = 88 + 4 + vertexCount * 6 + 2 + 4 + indices.length * 2 + 4 * 4 + GRID * 4 * 2 + 8
  const buffer = new ArrayBuffer(size)
  const writer = new MeshWriter(buffer)

  writeMesh(writer, {
    center,
    minHeight,
    maxHeight,
    radius,
    vertexCount,
    channels: [grid.us, grid.vs, normalizedHeights],
    order,
    indices,
    edges: edgeIndices(remap),
  })

  const tile = new Uint8Array(buffer, 0, writer.offset)

  if (!water) return tile

  const extension = waterMaskExtension(west, south, span)
  const withMask = new Uint8Array(tile.length + extension.length)

  withMask.set(tile)
  withMask.set(extension, tile.length)

  return withMask
}

export const layerJson = ({ water = false }: { water?: boolean } = {}): object => {
  const available = Array.from({ length: FIXTURE_MAX_LEVEL + 1 }, (_entry, level) => [
    { startX: 0, startY: 0, endX: 2 ** (level + 1) - 1, endY: 2 ** level - 1 },
  ])

  return {
    tilejson: '2.1.0',
    name: 'react-three-earth fixture terrain',
    format: 'quantized-mesh-1.0',
    version: '1.0.0',
    scheme: 'tms',
    projection: 'EPSG:4326',
    bounds: [-180, -90, 180, 90],
    tiles: ['{z}/{x}/{y}.terrain'],
    maxzoom: FIXTURE_MAX_LEVEL,
    available,
    ...(water ? { extensions: ['watermask'] } : {}),
  }
}
