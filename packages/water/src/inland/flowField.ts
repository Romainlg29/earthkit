/** Texels along a flow map's side. */
export const FLOW_MAP_SIZE = 512
/** Cells along the coarser grid the flow's direction is spread on. */
const FLOW_GRID_SIZE = 128

/** How far from a bank its distance is known, either side, texels. */
export const FLOW_BANK_TEXELS = 8
/** The fastest water a flow map holds, metres per second. */
export const FLOW_MAXIMUM_SPEED = 8

/** Rows each step of a build works through before it gives way. */
const ROWS_PER_STEP = 16
/** Vertices, likewise. */
const POINTS_PER_STEP = 2000
/** Scanlines a texel is sampled with; along them its share is exact. */
const SCANLINES_PER_TEXEL = 4
const FAR = 1e12
/** Cells of the direction's grid a texel. */
const GRID_SCALE = FLOW_GRID_SIZE / FLOW_MAP_SIZE

/** Water to draw on a flow map, in its texels: x from the west, y from the south. Rings and paths are flat `x, y` lists. */
export interface FlowMapWater {
  /** Rivers and lakes: each polygon's rings, holes included. */
  polygons: readonly (readonly Float64Array[])[]
  /** The rivers' middle lines, downstream. */
  lines: readonly FlowMapLine[]
}

/** A river's middle line on a flow map. */
export interface FlowMapLine {
  /** Flat `x, y` list, downstream. */
  path: Float64Array
  widthTexels: number
  speedMetersPerSecond: number
}

/** What `buildFlowMap` fills. */
export interface FlowMapTarget {
  /** `FLOW_MAP_SIZE`² texels of four bytes: the distance to the bank, the flow east, the flow north, the speed. */
  data: Uint8Array
  /** How far across the water a middle line's flow is felt, texels. */
  reachTexels: number
}

/**
 * Buffers of a build, made once: a map is built again each time the camera has moved on.
 *
 * @internal
 */
export class FlowMapScratch {
  readonly coverage = new Float32Array(FLOW_MAP_SIZE ** 2)
  readonly scanline = new Float32Array(FLOW_MAP_SIZE + 2)
  readonly outside = new Float64Array(FLOW_MAP_SIZE ** 2)
  readonly inside = new Float64Array(FLOW_MAP_SIZE ** 2)
  readonly line = new Float64Array(FLOW_MAP_SIZE)
  readonly boundaries = new Float64Array(FLOW_MAP_SIZE + 1)
  readonly sites = new Uint16Array(FLOW_MAP_SIZE)
  /** The flow's grid: east, north, speed and weight, four numbers a cell. */
  readonly flow = new Float32Array(FLOW_GRID_SIZE ** 2 * 4)
  /** Cells from a river's line to each cell through the water, plus 1; 0 where none leads. */
  readonly steps = new Uint16Array(FLOW_GRID_SIZE ** 2)
  readonly queue = new Uint16Array(FLOW_GRID_SIZE ** 2)
  /** 1 for each texel whose water a river's line runs through, however far along the water. */
  readonly running = new Uint8Array(FLOW_MAP_SIZE ** 2)
  readonly texels = new Uint32Array(FLOW_MAP_SIZE ** 2)
}

/** Raises each texel to the share of it the polygons cover. Overlapping ones (a river cut into map tiles) join without a seam. */
const coverPolygons = function* (polygons: FlowMapWater['polygons'], scratch: FlowMapScratch): Generator<void, void, void> {
  const crossings: number[] = []
  let points = 0

  for (const rings of polygons) {
    const [lowest, highest] = rowsReached(rings)

    const pointsPerRow = rings.reduce((sum, ring) => sum + ring.length / 2, FLOW_MAP_SIZE / 8)

    for (let row = lowest; row <= highest; row++) {
      coverRow(rings, row, crossings, scratch)
      points += pointsPerRow
      if (points > POINTS_PER_STEP) {
        points = 0
        yield
      }
    }
  }
}

/** Raises a row's texels to the share the rings cover. */
const coverRow = (rings: readonly Float64Array[], row: number, crossings: number[], scratch: FlowMapScratch): void => {
  scratch.scanline.fill(0)
  for (let line = 0; line < SCANLINES_PER_TEXEL; line++) {
    ringCrossings(rings, row + (line + 0.5) / SCANLINES_PER_TEXEL, crossings)
    for (let pair = 0; pair + 1 < crossings.length; pair += 2) addSpan(scratch.scanline, crossings[pair]!, crossings[pair + 1]!)
  }

  raiseRow(scratch, row)
}

/** The first and last rows of the map the rings reach (an empty range when none). */
const rowsReached = (rings: readonly Float64Array[]): [number, number] => {
  let lowest = Infinity
  let highest = -Infinity

  for (const ring of rings) {
    for (let index = 1; index < ring.length; index += 2) {
      lowest = Math.min(lowest, ring[index]!)
      highest = Math.max(highest, ring[index]!)
    }
  }

  return [Math.max(0, Math.floor(lowest)), Math.min(FLOW_MAP_SIZE - 1, Math.floor(highest))]
}

/** Where the rings cross the scanline at `y`, sorted. */
const ringCrossings = (rings: readonly Float64Array[], y: number, crossings: number[]): void => {
  crossings.length = 0
  for (const ring of rings) {
    let fromX = ring.at(-2)!
    let fromY = ring.at(-1)!

    for (let index = 0; index < ring.length; index += 2) {
      const toX = ring[index]!
      const toY = ring[index + 1]!

      // Half-open, so a vertex on the scanline counts once.
      if (fromY <= y !== toY <= y) crossings.push(fromX + ((y - fromY) / (toY - fromY)) * (toX - fromX))

      fromX = toX
      fromY = toY
    }
  }

  crossings.sort((left, right) => left - right)
}

/** Adds a scanline's span to the texels it covers, the first and last by their share. */
const addSpan = (scanline: Float32Array, from: number, to: number): void => {
  const start = Math.max(from, 0)
  const end = Math.min(to, FLOW_MAP_SIZE)

  if (end <= start) return

  const first = Math.floor(start)
  const last = Math.min(Math.floor(end), FLOW_MAP_SIZE - 1)

  if (first === last) {
    scanline[first]! += end - start

    return
  }

  scanline[first]! += first + 1 - start
  for (let column = first + 1; column < last; column++) scanline[column]! += 1

  scanline[last]! += end - last
}

const raiseRow = ({ coverage, scanline }: FlowMapScratch, row: number): void => {
  const start = row * FLOW_MAP_SIZE

  for (let column = 0; column < FLOW_MAP_SIZE; column++) {
    const share = scanline[column]! / SCANLINES_PER_TEXEL

    if (share > coverage[start + column]!) coverage[start + column] = Math.min(share, 1)
  }
}

/** Raises the texels along each line, as wide as its river. */
const coverLines = function* (lines: FlowMapWater['lines'], coverage: Float32Array): Generator<void, void, void> {
  let segments = 0

  for (const { path, widthTexels } of lines) {
    // A stream under a texel wide covers its share of it.
    const radius = Math.max(widthTexels / 2, 0.5)
    const share = Math.min(widthTexels, 1)

    for (let index = 0; index + 3 < path.length; index += 2) {
      coverSegment(coverage, segmentOf(path, index), radius, share)
      if (++segments % (POINTS_PER_STEP / 20) === 0) yield
    }
  }
}

/** A piece of a line, in texels. */
interface Segment {
  x: number
  y: number
  alongX: number
  alongY: number
  lengthSquared: number
}

const segmentOf = (path: Float64Array, index: number): Segment => {
  const x = path[index]!
  const y = path[index + 1]!
  const alongX = path[index + 2]! - x
  const alongY = path[index + 3]! - y

  return { x, y, alongX, alongY, lengthSquared: alongX * alongX + alongY * alongY }
}

const squaredDistanceTo = ({ x, y, alongX, alongY, lengthSquared }: Segment, atX: number, atY: number): number => {
  const share = lengthSquared === 0 ? 0 : Math.min(Math.max(((atX - x) * alongX + (atY - y) * alongY) / lengthSquared, 0), 1)

  return (atX - x - alongX * share) ** 2 + (atY - y - alongY * share) ** 2
}

/** The cells of a square grid a segment reaches within `radius`, clipped to it. */
const cellsReached = ({ x, y, alongX, alongY }: Segment, radius: number, size: number) => ({
  west: Math.max(0, Math.floor(Math.min(x, x + alongX) - radius)),
  east: Math.min(size - 1, Math.floor(Math.max(x, x + alongX) + radius)),
  south: Math.max(0, Math.floor(Math.min(y, y + alongY) - radius)),
  north: Math.min(size - 1, Math.floor(Math.max(y, y + alongY) + radius)),
})

const coverSegment = (coverage: Float32Array, segment: Segment, radius: number, share: number): void => {
  const { west, east, south, north } = cellsReached(segment, radius + 1, FLOW_MAP_SIZE)

  for (let row = south; row <= north; row++) {
    for (let column = west; column <= east; column++) {
      const distance = Math.sqrt(squaredDistanceTo(segment, column + 0.5, row + 0.5))
      const covered = Math.min(Math.max(radius + 0.5 - distance, 0), 1) * share
      const at = row * FLOW_MAP_SIZE + column

      if (covered > coverage[at]!) coverage[at] = covered
    }
  }
}

/** The squared distances to the water and to the land, texels, to a fraction of one from the texels' shares (as TinySDF). */
const bankDistances = function* (scratch: FlowMapScratch): Generator<void, void, void> {
  const { coverage, outside, inside } = scratch

  for (let index = 0; index < coverage.length; index++) startDistances(scratch, index)

  yield
  for (const distances of [outside, inside]) {
    for (let line = 0; line < FLOW_MAP_SIZE; line++) {
      lowerEnvelope(distances, line, FLOW_MAP_SIZE, scratch)
      if (line % ROWS_PER_STEP === 0) yield
    }

    for (let line = 0; line < FLOW_MAP_SIZE; line++) {
      lowerEnvelope(distances, line * FLOW_MAP_SIZE, 1, scratch)
      if (line % ROWS_PER_STEP === 0) yield
    }
  }
}

const startDistances = ({ coverage, outside, inside }: FlowMapScratch, index: number): void => {
  const share = coverage[index]!

  outside[index] = share <= 0 ? FAR : Math.max(0, 0.5 - share) ** 2
  inside[index] = share >= 1 ? FAR : Math.max(0, share - 0.5) ** 2
}

/** One line of the squared distance transform (Felzenszwalb & Huttenlocher 2012). */
const lowerEnvelope = (distances: Float64Array, offset: number, stride: number, { line, boundaries, sites }: FlowMapScratch): void => {
  let last = 0

  for (let at = 0; at < FLOW_MAP_SIZE; at++) line[at] = distances[offset + at * stride]!

  sites[0] = 0
  boundaries[0] = -FAR
  boundaries[1] = FAR
  for (let at = 1; at < FLOW_MAP_SIZE; at++) {
    let crossing = parabolaCrossing(line, sites[last]!, at)

    while (crossing <= boundaries[last]! && last > 0) crossing = parabolaCrossing(line, sites[--last]!, at)

    sites[++last] = at
    boundaries[last] = crossing
    boundaries[last + 1] = FAR
  }

  last = 0
  for (let at = 0; at < FLOW_MAP_SIZE; at++) {
    while (boundaries[last + 1]! < at) last++

    const site = sites[last]!

    distances[offset + at * stride] = line[site]! + (at - site) ** 2
  }
}

const parabolaCrossing = (line: Float64Array, from: number, to: number): number => (line[to]! - line[from]! + to * to - from * from) / (2 * (to - from))

/**
 * Marks the water the lines run through, texel by texel: the flow's grid is too coarse to tell a lake from the stream that
 * passes beside it.
 */
const markRunningWater = function* (lines: FlowMapWater['lines'], scratch: FlowMapScratch): Generator<void, void, void> {
  let marked = 0
  let segments = 0

  scratch.running.fill(0)
  for (const { path } of lines) {
    for (let index = 0; index + 3 < path.length; index += 2) {
      marked = markSegment(segmentOf(path, index), marked, scratch)
      if (++segments % (POINTS_PER_STEP / 20) === 0) yield
    }
  }

  for (let at = 0; at < marked; at++) {
    if (at % (POINTS_PER_STEP * 10) === 0) yield

    marked = markAround(scratch.texels[at]!, marked, scratch)
  }
}

/** Marks the wet texels beside one. Returns how many are marked. */
const markAround = (texel: number, marked: number, scratch: FlowMapScratch): number => {
  const column = texel % FLOW_MAP_SIZE
  let count = marked

  if (column > 0) count = markTexel(texel - 1, count, scratch)

  if (column < FLOW_MAP_SIZE - 1) count = markTexel(texel + 1, count, scratch)

  if (texel >= FLOW_MAP_SIZE) count = markTexel(texel - FLOW_MAP_SIZE, count, scratch)

  if (texel < FLOW_MAP_SIZE * (FLOW_MAP_SIZE - 1)) count = markTexel(texel + FLOW_MAP_SIZE, count, scratch)

  return count
}

/** Marks the wet texels a piece of a line crosses. Returns how many are marked. */
const markSegment = (segment: Segment, marked: number, scratch: FlowMapScratch): number => {
  const { west, east, south, north } = cellsReached(segment, 1, FLOW_MAP_SIZE)
  let count = marked

  for (let row = south; row <= north; row++) {
    for (let column = west; column <= east; column++) {
      // Half a texel's diagonal, squared.
      if (squaredDistanceTo(segment, column + 0.5, row + 0.5) <= 0.5) count = markTexel(row * FLOW_MAP_SIZE + column, count, scratch)
    }
  }

  return count
}

/** Marks and queues a texel, if it is wet and not marked yet. Returns how many are marked. */
const markTexel = (texel: number, marked: number, { coverage, running, texels }: FlowMapScratch): number => {
  if (running[texel] === 1 || coverage[texel] === 0) return marked

  running[texel] = 1
  texels[marked] = texel

  return marked + 1
}

/**
 * Spreads the lines' direction and speed over the water around them, cell by cell through the water: a wide river flows from
 * bank to bank, and a lake beside a stream stays still.
 */
const spreadFlow = function* (lines: FlowMapWater['lines'], reachTexels: number, scratch: FlowMapScratch): Generator<void, void, void> {
  const { flow, steps, queue } = scratch
  let segments = 0

  flow.fill(0)
  for (const line of lines) {
    for (let index = 0; index + 3 < line.path.length; index += 2) {
      layFlow(flow, segmentOf(line.path, index), line.speedMetersPerSecond)
      if (++segments % (POINTS_PER_STEP / 20) === 0) yield
    }
  }

  let queued = startSpreading(scratch)

  yield
  const reachCells = reachTexels * GRID_SCALE

  for (let at = 0; at < queued; at++) {
    const cell = queue[at]!

    if (at % POINTS_PER_STEP === 0) yield

    // Dry cells take the flow beside them, for the banks between, and pass it no further.
    if (steps[cell]! <= reachCells && isRunning(scratch.running, cell)) queued = flowOn(scratch, cell, queued)
  }

  for (let cell = 0; cell < steps.length; cell++) flow[cell * 4 + 2]! *= 1 - smoothShare((steps[cell]! - 1) / reachCells)
}

/** Averages the lines' flow in the cells they cross and queues those. Returns how many. */
const startSpreading = ({ flow, steps, queue }: FlowMapScratch): number => {
  let queued = 0

  for (let cell = 0; cell < steps.length; cell++) {
    const weight = flow[cell * 4 + 3]!

    steps[cell] = weight > 0 ? 1 : 0
    if (weight === 0) continue

    for (let part = 0; part < 4; part++) flow[cell * 4 + part]! /= weight

    queue[queued++] = cell
  }

  return queued
}

/** 0 up to a quarter, 1 from 1 on: how much a flow has slowed at a share of its reach. */
const smoothShare = (share: number): number => {
  const within = Math.min(Math.max((share - 0.25) / 0.75, 0), 1)

  return within * within * (3 - 2 * within)
}

/** Whether any of a cell's texels holds running water. */
const isRunning = (running: Uint8Array, cell: number): boolean => {
  const side = FLOW_MAP_SIZE / FLOW_GRID_SIZE
  const column = (cell % FLOW_GRID_SIZE) * side
  const row = Math.floor(cell / FLOW_GRID_SIZE) * side

  for (let y = row; y < row + side; y++) {
    for (let x = column; x < column + side; x++) if (running[y * FLOW_MAP_SIZE + x] === 1) return true
  }

  return false
}

/** Gives a cell's flow on to the neighbours that have none, and queues them. Returns the queue's new length. */
const flowOn = ({ flow, steps, queue }: FlowMapScratch, cell: number, queued: number): number => {
  const column = cell % FLOW_GRID_SIZE
  let length = queued

  for (let side = 0; side < 4; side++) {
    const step = side < 2 ? side * 2 - 1 : (side * 2 - 5) * FLOW_GRID_SIZE
    const next = cell + step

    if (next < 0 || next >= steps.length || steps[next] !== 0) continue

    // Not round the map's edge.
    if (side < 2 && (column + step < 0 || column + step >= FLOW_GRID_SIZE)) continue

    averageAround(flow, steps, next, steps[cell]!)
    steps[next] = steps[cell]! + 1
    queue[length++] = next
  }

  return length
}

/** A cell's flow as the mean of the cells around it that are at most `farthest` steps from a line. */
const averageAround = (flow: Float32Array, steps: Uint16Array, cell: number, farthest: number): void => {
  const column = cell % FLOW_GRID_SIZE
  const row = Math.floor(cell / FLOW_GRID_SIZE)
  let count = 0

  for (let y = Math.max(row - 1, 0); y <= Math.min(row + 1, FLOW_GRID_SIZE - 1); y++) {
    for (let x = Math.max(column - 1, 0); x <= Math.min(column + 1, FLOW_GRID_SIZE - 1); x++) {
      const from = y * FLOW_GRID_SIZE + x

      if (steps[from] === 0 || steps[from]! > farthest) continue

      count++
      for (let part = 0; part < 4; part++) flow[cell * 4 + part]! += flow[from * 4 + part]!
    }
  }

  for (let part = 0; part < 4; part++) flow[cell * 4 + part]! /= count
}

/** Adds a piece's direction to the grid's cells around it, the nearer the stronger. */
const layFlow = (grid: Float32Array, texels: Segment, speed: number): void => {
  const { lengthSquared } = texels

  if (lengthSquared === 0) return

  const length = Math.sqrt(lengthSquared)
  const segment: Segment = {
    x: texels.x * GRID_SCALE,
    y: texels.y * GRID_SCALE,
    alongX: texels.alongX * GRID_SCALE,
    alongY: texels.alongY * GRID_SCALE,
    lengthSquared: lengthSquared * GRID_SCALE * GRID_SCALE,
  }
  const { west, east, south, north } = cellsReached(segment, 1, FLOW_GRID_SIZE)

  for (let row = south; row <= north; row++) {
    for (let column = west; column <= east; column++) {
      const squared = squaredDistanceTo(segment, column + 0.5, row + 0.5)

      if (squared >= 1) continue

      const weight = (1 - squared) ** 2
      const at = (row * FLOW_GRID_SIZE + column) * 4

      grid[at]! += (texels.alongX / length) * weight
      grid[at + 1]! += (texels.alongY / length) * weight
      grid[at + 2]! += speed * weight
      grid[at + 3]! += weight
    }
  }
}

/** A grid's value at a point in its cells, blended between the four around it. */
const sampleGrid = (grid: Float32Array, x: number, y: number, part: number): number => {
  const size = FLOW_GRID_SIZE
  const column = Math.min(Math.max(x - 0.5, 0), size - 1.001)
  const row = Math.min(Math.max(y - 0.5, 0), size - 1.001)
  const west = Math.floor(column)
  const south = Math.floor(row)
  const at = (south * size + west) * 4 + part
  const across = column - west
  const along = row - south

  return (grid[at]! * (1 - across) + grid[at + 4]! * across) * (1 - along) + (grid[at + size * 4]! * (1 - across) + grid[at + size * 4 + 4]! * across) * along
}

/** Writes the map's texels: bytes, the flow only near the water. */
const writeTexels = function* ({ data }: FlowMapTarget, scratch: FlowMapScratch): Generator<void, void, void> {
  const { coverage, running, outside, inside, flow } = scratch

  for (let row = 0; row < FLOW_MAP_SIZE; row++) {
    if (row % ROWS_PER_STEP === 0) yield

    for (let column = 0; column < FLOW_MAP_SIZE; column++) {
      const at = row * FLOW_MAP_SIZE + column
      const distance = Math.sqrt(inside[at]!) - Math.sqrt(outside[at]!)

      data[at * 4] = Math.round(Math.min(Math.max(distance / (FLOW_BANK_TEXELS * 2) + 0.5, 0), 1) * 255)
      // The land beside water carries its flow too, for the blend across the bank.
      if (distance > -FLOW_BANK_TEXELS && (running[at] === 1 || (coverage[at] === 0 && !isBesideStill(scratch, column, row)))) writeFlow(data, at, flow)
      else writeStill(data, at * 4)
    }
  }
}

/** Whether a texel touches still water, whose bank its flow would show on: the map is read blended between texels. */
const isBesideStill = ({ coverage, running }: FlowMapScratch, column: number, row: number): boolean => {
  for (let y = Math.max(row - 1, 0); y <= Math.min(row + 1, FLOW_MAP_SIZE - 1); y++) {
    for (let x = Math.max(column - 1, 0); x <= Math.min(column + 1, FLOW_MAP_SIZE - 1); x++) {
      const at = y * FLOW_MAP_SIZE + x

      if (coverage[at]! > 0 && running[at] === 0) return true
    }
  }

  return false
}

const writeStill = (data: Uint8Array, at: number): void => {
  data[at + 1] = 128
  data[at + 2] = 128
  data[at + 3] = 0
}

/** The flow at a texel: its direction as a unit vector, 128 for none, and its speed. */
const writeFlow = (data: Uint8Array, texel: number, grid: Float32Array): void => {
  const x = ((texel % FLOW_MAP_SIZE) + 0.5) * GRID_SCALE
  const y = (Math.floor(texel / FLOW_MAP_SIZE) + 0.5) * GRID_SCALE
  const at = texel * 4
  const weight = sampleGrid(grid, x, y, 3)
  const east = sampleGrid(grid, x, y, 0)
  const north = sampleGrid(grid, x, y, 1)
  const length = Math.hypot(east, north)

  if (!(weight > 1e-12) || length < 1e-12) {
    writeStill(data, at)

    return
  }

  // Lines that meet head on, or a flow turning round, slow down where they cancel out.
  const agreement = Math.min(length / weight, 1)

  data[at + 1] = Math.round(128 + (east / length) * 127)
  data[at + 2] = Math.round(128 + (north / length) * 127)
  data[at + 3] = Math.round(Math.min((sampleGrid(grid, x, y, 2) / weight / FLOW_MAXIMUM_SPEED) * agreement, 1) * 255)
}

/**
 * Builds a flow map: where water lies, how far its banks are, and which way and how fast it flows. A generator that gives
 * way every few rows, so a caller spreads it over frames (`FlowMapBuilder`).
 *
 * @internal
 */
export const buildFlowMap = function* (water: FlowMapWater, target: FlowMapTarget, scratch: FlowMapScratch): Generator<void, void, void> {
  scratch.coverage.fill(0)
  yield* coverPolygons(water.polygons, scratch)
  yield* coverLines(water.lines, scratch.coverage)
  yield* bankDistances(scratch)
  yield* markRunningWater(water.lines, scratch)
  yield* spreadFlow(water.lines, target.reachTexels, scratch)
  yield* writeTexels(target, scratch)
}
