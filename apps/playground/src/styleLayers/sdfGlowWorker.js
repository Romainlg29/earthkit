// @ts-check
// The `sdf-glow` worker module: loaded by the vector tile worker with import(), so it is plain, self-contained
// JavaScript (no imports at run time). For each line segment it emits one quad, the segment's rectangle widened
// by the glow radius, carrying both endpoints; the material computes the exact distance to the segment.

/** @typedef {import('@earthkit/globe/plugin-worker').WorkerLayerTypeHost} WorkerLayerTypeHost */
/** @typedef {import('@earthkit/globe/plugin-worker').WorkerTileBuilderOptions} WorkerTileBuilderOptions */
/** @typedef {import('@earthkit/globe/plugin-worker').WorkerFeature} WorkerFeature */
/** @typedef {import('@earthkit/globe/plugin-worker').WorkerPoint} WorkerPoint */
/** @typedef {import('@earthkit/globe/plugin-worker').WorkerRgba} WorkerRgba */

const INITIAL_VERTEX_CAPACITY = 256
const VERTICES_PER_QUAD = 4
const INDICES_PER_QUAD = 6

/**
 * A copy of `array` in a new array of `length` elements, the rest zero.
 *
 * @template {Float32Array | Uint8Array | Uint32Array} TypedArray
 * @param {TypedArray} array The full array.
 * @param {number} length The new length.
 * @param {{ new (length: number): TypedArray }} ArrayType The array's own type.
 * @returns {TypedArray} The larger array.
 */
const enlarged = (array, length, ArrayType) => {
  const larger = new ArrayType(length)

  larger.set(array)

  return larger
}

/** The vertex attributes of the tiles' quads, in typed arrays that double when they fill. */
class QuadBuffers {
  constructor() {
    this.vertexCount = 0
    this.vertexCapacity = INITIAL_VERTEX_CAPACITY
    this.positions = new Float32Array(this.vertexCapacity * 2)
    this.starts = new Float32Array(this.vertexCapacity * 2)
    this.ends = new Float32Array(this.vertexCapacity * 2)
    this.colors = new Uint8Array(this.vertexCapacity * 4)
    this.radii = new Float32Array(this.vertexCapacity)
    this.intensities = new Float32Array(this.vertexCapacity)
    this.indices = new Uint32Array((this.vertexCapacity / VERTICES_PER_QUAD) * INDICES_PER_QUAD)
    /** The corners of the quad being added, x then y each. */
    this.corners = new Float64Array(8)
    /** @type {WorkerRgba | Uint8Array} */
    this.color = new Uint8Array(4)
    this.radiusPixels = 0
    this.intensity = 0
  }

  /** The paint every vertex of the next quads carries. */
  setPaint(color, radiusPixels, intensity) {
    this.color = color
    this.radiusPixels = radiusPixels
    this.intensity = intensity
  }

  grow() {
    this.vertexCapacity *= 2
    this.positions = enlarged(this.positions, this.vertexCapacity * 2, Float32Array)
    this.starts = enlarged(this.starts, this.vertexCapacity * 2, Float32Array)
    this.ends = enlarged(this.ends, this.vertexCapacity * 2, Float32Array)
    this.colors = enlarged(this.colors, this.vertexCapacity * 4, Uint8Array)
    this.radii = enlarged(this.radii, this.vertexCapacity, Float32Array)
    this.intensities = enlarged(this.intensities, this.vertexCapacity, Float32Array)
    this.indices = enlarged(this.indices, (this.vertexCapacity / VERTICES_PER_QUAD) * INDICES_PER_QUAD, Uint32Array)
  }

  /** One quad: the corners set in `corners`, the segment's endpoints and the paint on each vertex. */
  addQuad(start, end) {
    if (this.vertexCount + VERTICES_PER_QUAD > this.vertexCapacity) this.grow()

    const first = this.vertexCount

    for (let corner = 0; corner < VERTICES_PER_QUAD; corner++) {
      const vertex = first + corner

      this.positions[vertex * 2] = this.corners[corner * 2]
      this.positions[vertex * 2 + 1] = this.corners[corner * 2 + 1]
      this.starts[vertex * 2] = start.x
      this.starts[vertex * 2 + 1] = start.y
      this.ends[vertex * 2] = end.x
      this.ends[vertex * 2 + 1] = end.y

      for (let channel = 0; channel < 4; channel++) this.colors[vertex * 4 + channel] = this.color[channel]

      this.radii[vertex] = this.radiusPixels
      this.intensities[vertex] = this.intensity
    }

    const base = (first / VERTICES_PER_QUAD) * INDICES_PER_QUAD

    this.indices[base] = first
    this.indices[base + 1] = first + 1
    this.indices[base + 2] = first + 2
    this.indices[base + 3] = first
    this.indices[base + 4] = first + 2
    this.indices[base + 5] = first + 3
    this.vertexCount += VERTICES_PER_QUAD
  }
}

// The tile's mesh is built from small classes, not object literals (the hot-code rule checks every function of a
// worker module). The library reads only their own properties (`Object.entries`) and copies them, so it sees the same
// plain `{ attributes, indices }` the skill shows.

/** A vertex attribute as the library reads it: `{ array, itemSize, normalized? }`. */
class GlowAttribute {
  constructor(array, itemSize, normalized) {
    this.array = array
    this.itemSize = itemSize

    if (normalized) this.normalized = true
  }

  vertexCount() {
    return this.array.length / this.itemSize
  }
}

/** The attributes of a tile's mesh, named as the material reads them: the used part of each buffer. */
class GlowAttributes {
  /** @param {QuadBuffers} buffers The quads of one layer in one tile. */
  constructor(buffers) {
    const count = buffers.vertexCount

    this.position = new GlowAttribute(buffers.positions.slice(0, count * 2), 2, false)
    this.segmentStart = new GlowAttribute(buffers.starts.slice(0, count * 2), 2, false)
    this.segmentEnd = new GlowAttribute(buffers.ends.slice(0, count * 2), 2, false)
    this['sdf-glow-color'] = new GlowAttribute(buffers.colors.slice(0, count * 4), 4, true)
    this['sdf-glow-radius-pixels'] = new GlowAttribute(buffers.radii.slice(0, count), 1, false)
    this['sdf-glow-intensity'] = new GlowAttribute(buffers.intensities.slice(0, count), 1, false)
  }

  vertexCount() {
    return this.position.vertexCount()
  }
}

/** A tile's mesh: `{ attributes, indices }`. */
class GlowGeometry {
  /** @param {QuadBuffers} buffers The quads of one layer in one tile. */
  constructor(buffers) {
    this.attributes = new GlowAttributes(buffers)
    this.indices = buffers.indices.slice(0, (buffers.vertexCount / VERTICES_PER_QUAD) * INDICES_PER_QUAD)
  }

  isEmpty() {
    return this.attributes.vertexCount() === 0
  }
}

/** Collects one layer's features in one tile as quads. */
class GlowTileBuilder {
  /**
   * @param {WorkerLayerTypeHost} host The library's helpers.
   * @param {WorkerTileBuilderOptions} options The layer, zoom and tile.
   */
  constructor(host, options) {
    this.host = host
    this.layer = options.layer
    this.zoom = options.zoom
    this.unitsPerPixel = options.unitsPerPixel
    this.buffers = new QuadBuffers()
  }

  /** A square of one radius around a point. */
  addPoint(point, radius) {
    const corners = this.buffers.corners

    corners[0] = point.x - radius
    corners[1] = point.y - radius
    corners[2] = point.x + radius
    corners[3] = point.y - radius
    corners[4] = point.x + radius
    corners[5] = point.y + radius
    corners[6] = point.x - radius
    corners[7] = point.y + radius
    this.buffers.addQuad(point, point)
  }

  /** The segment's rectangle widened by one radius along and across it. */
  addSegment(start, end, radius) {
    const length = Math.sqrt((end.x - start.x) ** 2 + (end.y - start.y) ** 2)

    if (length === 0) return

    const alongX = ((end.x - start.x) / length) * radius
    const alongY = ((end.y - start.y) / length) * radius
    const acrossX = -alongY
    const acrossY = alongX
    const corners = this.buffers.corners

    corners[0] = start.x - alongX + acrossX
    corners[1] = start.y - alongY + acrossY
    corners[2] = end.x + alongX + acrossX
    corners[3] = end.y + alongY + acrossY
    corners[4] = end.x + alongX - acrossX
    corners[5] = end.y + alongY - acrossY
    corners[6] = start.x - alongX - acrossX
    corners[7] = start.y - alongY - acrossY
    this.buffers.addQuad(start, end)
  }

  /**
   * @param {WorkerFeature} feature The feature to draw.
   * @param {WorkerPoint[][]} geometry Its rings or points, in tile units.
   */
  addFeature(feature, geometry) {
    const radiusPixels = this.host.clampReach(this.layer.evaluate('paint', 'sdf-glow-radius-pixels', this.zoom, feature))

    if (!(radiusPixels > 0)) return

    this.buffers.setPaint(
      this.layer.evaluateColor('sdf-glow-color', this.zoom, feature),
      radiusPixels,
      /** @type {number} */ (this.layer.evaluate('paint', 'sdf-glow-intensity', this.zoom, feature)),
    )

    const radius = radiusPixels * this.unitsPerPixel

    for (const ring of geometry) {
      if (feature.type === 1 || ring.length === 1) {
        for (const point of ring) this.addPoint(point, radius)

        continue
      }

      for (let index = 1; index < ring.length; index++) this.addSegment(ring[index - 1], ring[index], radius)
    }
  }

  finish() {
    const geometry = new GlowGeometry(this.buffers)

    return geometry.isEmpty() ? null : geometry
  }
}

/** The `sdf-glow` layer type: one tile builder per layer and tile. */
class SdfGlowLayerType {
  /** @param {WorkerLayerTypeHost} host The library's helpers. */
  constructor(host) {
    this.host = host
  }

  /** @param {WorkerTileBuilderOptions} options The layer, zoom and tile. */
  createTileBuilder(options) {
    return new GlowTileBuilder(this.host, options)
  }
}

/** @param {WorkerLayerTypeHost} host The library's helpers. */
export const sdfGlow = host => new SdfGlowLayerType(host)
