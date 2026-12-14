import { abs, clamp, float, Fn, fract, If, instanceIndex, int, ivec2, max, min, select, storageTexture, texture, uint, vec2, vec4 } from 'three/tsl'
import { HalfFloatType, LinearFilter, RepeatWrapping, type Texture, type Vector2 } from 'three'
import { StorageTexture, type ComputeNode, type Node, type StorageBufferNode, type UniformNode } from 'three/webgpu'

/**
 * What the shore pass reads and writes, from `WaveDepthCache`: the wrapping tiles and textures, the pass's buffers and
 * the square's place.
 *
 * @internal
 */
export interface DepthCacheKernelNodes {
  tiles: StorageBufferNode<'vec4'>
  seeds: readonly StorageBufferNode<'uint'>[]
  shoreBuffers: readonly StorageBufferNode<'vec4'>[]
  shoreLevels: readonly StorageBufferNode<'float'>[]
  ground: StorageTexture
  shore: StorageTexture
  originColumn: UniformNode<'int', number>
  originRow: UniformNode<'int', number>
  halfSizeMeters: UniformNode<'float', number>
  centre: UniformNode<'vec2', Vector2>
}

/** The pass's view of the square, one thread a texel: its texel, its neighbours' reads and where it lies. */
interface DepthCacheGrid {
  nodes: DepthCacheKernelNodes
  size: number
  count: number
  index: Node<'int'>
  column: Node<'int'>
  row: Node<'int'>
  load: (x: Node<'int'>, y: Node<'int'>) => Node<'vec4'>
  read: (x: Node<'int'>, y: Node<'int'>) => Node<'vec4'>
  wrappedTexel: Node<'ivec2'>
  filled: StorageBufferNode<'vec4'>
  metresPerTexel: Node<'float'>
}

/** No shore found yet, in the jump flood's seeds. */
const NO_SEED = 0xffffffff

/**
 * The depth written where nothing is known, metres: deep enough that no wave is calmed.
 *
 * @internal
 */
export const UNKNOWN_DEPTH_METERS = 10_000

/** The steps, in texels, of the passes spreading the flat water's level: nearest first, out to 63 texels. */
const WATER_LEVEL_STEPS = [1, 2, 4, 8, 16, 32]
/** No flat water in reach. */
const NO_LEVEL = 1e9
/** Water is flat where its neighbours' levels differ by at most this many metres, or this slope of a texel if more. */
const FLAT_WATER_METERS = 0.05
const FLAT_WATER_SLOPE = 2e-3
/** The shore's blur, each way: offsets in texels and binomial weights (1 6 15 20 15 6 1, over 64). */
const SHORE_BLUR: ReadonlyArray<readonly [number, number]> = [-3, -2, -1, 0, 1, 2, 3].map(
  (offset, index) => [offset, [1, 6, 15, 20, 15, 6, 1][index]! / 64] as const,
)

/**
 * A half float texture the shore pass writes, filtered and wrapping round the square.
 *
 * @internal
 */
export const createWrappingTexture = (size: number, name: string): StorageTexture => {
  const created = new StorageTexture(size, size)

  created.type = HalfFloatType
  created.minFilter = LinearFilter
  created.magFilter = LinearFilter
  created.wrapS = RepeatWrapping
  created.wrapT = RepeatWrapping
  created.generateMipmaps = false
  created.name = name

  return created
}

const isWater = (texel: Node<'vec4'>) => texel.w.greaterThan(0.5).and(texel.x.greaterThanEqual(0.5))
const isLand = (texel: Node<'vec4'>) => texel.w.greaterThan(0.5).and(texel.x.lessThan(0.5))

/**
 * The shore pass: the water's level spread from its flat parts, seeds where water meets land, a jump flood carrying each
 * texel its nearest seed, then the ground texture and the way to the shore.
 *
 * @internal
 */
export const createDepthCacheKernels = (nodes: DepthCacheKernelNodes, size: number): ComputeNode[] => {
  const grid = createGrid(nodes, size)
  const fill = createFill(grid)
  const seed = createSeed(grid)
  const levels = createLevelKernels(grid)
  const flood = createJumpFlood(grid)
  const resolve = createResolve(grid, flood.nearest, levels.levels)
  const shoreRaw = nodes.shoreBuffers[0]!
  const shoreBlurred = nodes.shoreBuffers[1]!
  const across = createBlur(grid, shoreRaw, [1, 0], value => shoreBlurred.element(grid.index).assign(value))
  const down = createBlur(grid, shoreBlurred, [0, 1], value => storageTexture(nodes.shore, grid.wrappedTexel, value).toStack())

  return [fill, seed, levels.init, ...levels.steps, ...flood.steps, resolve, across, down]
}

const createGrid = (nodes: DepthCacheKernelNodes, size: number): DepthCacheGrid => {
  const index = instanceIndex.toInt()
  // The pass works on the square, from its south-west corner (rows from the south, as the ground texture's, sampled with
  // v northwards); the wrapping tiles and textures hold that corner at the origin's texel.
  const column = index.mod(size)
  const row = index.div(size)
  const wrappedColumn = (x: Node<'int'>) => nodes.originColumn.add(x).mod(size) as unknown as Node<'int'>
  const wrappedRow = (y: Node<'int'>) => nodes.originRow.add(y).mod(size) as unknown as Node<'int'>
  const load = (x: Node<'int'>, y: Node<'int'>) =>
    nodes.tiles.element(
      wrappedRow(clamp(y as never, 0, size - 1) as never)
        .mul(size)
        .add(wrappedColumn(clamp(x as never, 0, size - 1) as never)),
    ) as unknown as Node<'vec4'>
  // Where this texel of the square lies in the wrapping textures.
  const wrappedTexel = ivec2(wrappedColumn(column as never), wrappedRow(row as never))
  // The tiles, with the cracks between them filled (`fill`). Lent by the blur, which only writes after the resolve.
  const filled = nodes.shoreBuffers[1]!
  const read = (x: Node<'int'>, y: Node<'int'>) =>
    filled.element(
      clamp(y as never, 0, size - 1)
        .mul(size)
        .add(clamp(x as never, 0, size - 1) as never),
    ) as unknown as Node<'vec4'>

  return {
    nodes,
    size,
    count: size * size,
    index: index as unknown as Node<'int'>,
    column: column as unknown as Node<'int'>,
    row: row as unknown as Node<'int'>,
    load,
    read,
    wrappedTexel: wrappedTexel as unknown as Node<'ivec2'>,
    filled,
    metresPerTexel: nodes.halfSizeMeters.mul(2 / size) as unknown as Node<'float'>,
  }
}

/** Fills the cracks a texel wide between tiles of different detail from a drawn neighbour, so they stay open sea. */
const createFill = (grid: DepthCacheGrid): ComputeNode => {
  const { column, row, load } = grid

  return Fn(() => {
    const here = load(column, row)
    const east = load(column.add(1), row)
    const west = load(column.sub(1), row)
    const north = load(column, row.add(1))
    const south = load(column, row.sub(1))
    const drawn = (texel: Node<'vec4'>) => texel.w.greaterThan(0.5)

    grid.filled.element(grid.index).assign(select(drawn(here), here, select(drawn(east), east, select(drawn(west), west, select(drawn(north), north, south)))))
  })().compute(grid.count)
}

/** Seeds the jump flood where water meets land. */
const createSeed = (grid: DepthCacheGrid): ComputeNode => {
  const { column, row, read } = grid
  const first = grid.nodes.seeds[0]!

  return Fn(() => {
    const here = read(column, row)
    const shore = isWater(here).and(
      isLand(read(column.add(1), row))
        .or(isLand(read(column.sub(1), row)))
        .or(isLand(read(column, row.add(1))))
        .or(isLand(read(column, row.sub(1)))),
    )

    first.element(grid.index).assign(select(shore, uint(row).mul(65536).add(uint(column)), uint(NO_SEED)))
  })().compute(grid.count)
}

/**
 * The water's level, from its flat parts only, spread to every texel without one in passes of doubling steps (the
 * nearest flat water wins). See docs/spike/SPIKE.md, "The depth cache's water level".
 */
const createLevelKernels = (grid: DepthCacheGrid): { init: ComputeNode; steps: ComputeNode[]; levels: StorageBufferNode<'float'> } => {
  const { column, row, read, nodes } = grid
  const levelsFirst = nodes.shoreLevels[0]!
  const flatMeters = max(grid.metresPerTexel.mul(FLAT_WATER_SLOPE), FLAT_WATER_METERS)
  const init = Fn(() => {
    const here = read(column, row)
    const level = here.y
    const flatTo = (texel: Node<'vec4'>) => isWater(texel).and(abs(texel.y.sub(level)).lessThanEqual(flatMeters))
    const flat = isWater(here)
      .and(flatTo(read(column.add(1), row)))
      .and(flatTo(read(column.sub(1), row)))
      .and(flatTo(read(column, row.add(1))))
      .and(flatTo(read(column, row.sub(1))))

    levelsFirst.element(grid.index).assign(select(flat, level, float(NO_LEVEL)))
  })().compute(grid.count)
  const steps: ComputeNode[] = []
  let source = 0

  for (const step of WATER_LEVEL_STEPS) {
    steps.push(createLevelStep(grid, nodes.shoreLevels[source]!, nodes.shoreLevels[1 - source]!, step))
    source = 1 - source
  }

  return { init, steps, levels: nodes.shoreLevels[source]! }
}

/** One pass of the level's spread: each texel without one takes the lowest found `step` texels away. */
const createLevelStep = (grid: DepthCacheGrid, from: StorageBufferNode<'float'>, to: StorageBufferNode<'float'>, step: number): ComputeNode => {
  const { column, row, size, index } = grid

  return Fn(() => {
    const level = from.element(index).toVar()

    If(level.greaterThan(NO_LEVEL / 2), () => {
      for (const offsetX of [-step, 0, step]) {
        for (const offsetY of [-step, 0, step]) {
          if (offsetX === 0 && offsetY === 0) continue

          const x = clamp(column.add(offsetX) as never, 0, size - 1) as unknown as Node<'int'>
          const y = clamp(row.add(offsetY) as never, 0, size - 1) as unknown as Node<'int'>

          level.assign(min(level, from.element(y.mul(size).add(x))))
        }
      }
    })
    to.element(index).assign(level)
  })().compute(grid.count)
}

/** The jump flood's passes, halving steps: each texel carries its nearest seed. */
const createJumpFlood = (grid: DepthCacheGrid): { steps: ComputeNode[]; nearest: StorageBufferNode<'uint'> } => {
  const { seeds } = grid.nodes
  const steps: ComputeNode[] = []
  let source = 0

  for (let step = 2 ** Math.ceil(Math.log2(grid.size)) / 2; step >= 1; step /= 2) {
    steps.push(createJumpFloodStep(grid, seeds[source]!, seeds[1 - source]!, step))
    source = 1 - source
  }

  return { steps, nearest: seeds[source]! }
}

/** The squared distance in texels from this texel to a seed. */
const seedDistance = (grid: DepthCacheGrid, seed: Node<'uint'>): Node<'float'> => {
  const offsetX = float(seed.mod(65536)).sub(float(grid.column))
  const offsetY = float(seed.div(65536)).sub(float(grid.row))

  return offsetX.mul(offsetX).add(offsetY.mul(offsetY)) as unknown as Node<'float'>
}

const createJumpFloodStep = (grid: DepthCacheGrid, from: StorageBufferNode<'uint'>, to: StorageBufferNode<'uint'>, step: number): ComputeNode => {
  const { column, row, size, index } = grid

  return Fn(() => {
    const best = from.element(index).toVar()
    const bestDistance = float(1e12).toVar()

    If(best.notEqual(uint(NO_SEED)), () => {
      bestDistance.assign(seedDistance(grid, best as unknown as Node<'uint'>))
    })
    for (const offsetX of [-step, 0, step]) {
      for (const offsetY of [-step, 0, step]) {
        if (offsetX === 0 && offsetY === 0) continue

        const x = column.add(offsetX)
        const y = row.add(offsetY)

        If(x.greaterThanEqual(0).and(x.lessThan(size)).and(y.greaterThanEqual(0)).and(y.lessThan(size)), () => {
          const candidate = from.element(y.mul(size).add(x))

          If(candidate.notEqual(uint(NO_SEED)), () => {
            const distance = seedDistance(grid, candidate as unknown as Node<'uint'>)

            If(distance.lessThan(bestDistance), () => {
              bestDistance.assign(distance)
              best.assign(candidate)
            })
          })
        })
      }
    }

    to.element(index).assign(best)
  })().compute(grid.count)
}

/** The offset to the nearest shore on the plane and the signed distance to it, where one was `found`. */
const shoreOffset = (grid: DepthCacheGrid, here: Node<'vec4'>, shoreSeed: Node<'uint'>): { towards: Node<'vec2'>; distance: Node<'float'> } => {
  const { nodes, metresPerTexel } = grid
  const planeOf = (x: Node<'float'>, y: Node<'float'>) => vec2(x.add(0.5), y.add(0.5)).mul(metresPerTexel).sub(nodes.halfSizeMeters).add(nodes.centre)
  const shoreColumn = int(shoreSeed.mod(65536))
  const shoreRow = int(shoreSeed.div(65536))
  const shorePlane = planeOf(float(shoreColumn), float(shoreRow))
  const herePlane = planeOf(float(grid.column), float(grid.row))
  // The shore lies half a texel past its seed, the last water texel. On land the seed is the nearest water: the
  // offset turns round, so it points inland on both sides and the distance changes sign.
  const offset = shorePlane.sub(herePlane)
  const water = isWater(here)
  const reach = offset.length().add(metresPerTexel.mul(0.5))

  return {
    towards: select(water, offset, offset.negate()) as unknown as Node<'vec2'>,
    distance: select(water, reach, reach.negate()) as unknown as Node<'float'>,
  }
}

/** Writes the ground texture (water, level, known, depth) and the raw shore, from the flood and the level's spread. */
const createResolve = (grid: DepthCacheGrid, nearest: StorageBufferNode<'uint'>, levels: StorageBufferNode<'float'>): ComputeNode => {
  const { column, row, read, index, nodes, size } = grid
  const shoreRaw = nodes.shoreBuffers[0]!

  return Fn(() => {
    const here = read(column, row)
    const drawn = here.w.greaterThan(0.5)
    const shoreSeed = nearest.element(index)
    const found = shoreSeed.notEqual(uint(NO_SEED)).and(drawn)
    const towards = vec2(0).toVar()
    const distance = float(0).toVar()

    If(found, () => {
      const offset = shoreOffset(grid, here, shoreSeed as unknown as Node<'uint'>)

      towards.assign(offset.towards)
      distance.assign(offset.distance)
    })
    const shoreWeight = select(found, float(1), float(0))
    // The nearest flat water's level. Water with none in reach (a river a texel or two wide) keeps its own; land with
    // none takes its nearest water's, so the mesh's edge stays at that water's level rather than sinking to sea level.
    const spread = levels.element(index)
    const levelKnown = spread.lessThan(NO_LEVEL / 2)
    const seedLevel = float(0).toVar()

    If(found, () => {
      const seedIndex = shoreSeed.div(65536).mul(uint(size)).add(shoreSeed.mod(65536))
      const seedSpread = levels.element(seedIndex)

      seedLevel.assign(select(seedSpread.lessThan(NO_LEVEL / 2), seedSpread, read(int(shoreSeed.mod(65536)), int(shoreSeed.div(65536))).y))
    })
    const water = isWater(here)
    const level = select(levelKnown, spread, select(water, here.y, seedLevel))
    const levelWeight = select(drawn.and(levelKnown.or(water).or(found)), float(1), float(0))
    const value = vec4(
      // Where no tile was drawn the cache knows nothing: not water to the masks, so the terrain draws its own sea there.
      select(drawn, here.x, float(0)),
      // Over sea level, not over the plane: near 0 for a sea, so the half floats keep their millimetres.
      level.mul(levelWeight),
      levelWeight,
      select(drawn, max(here.z.negate(), 0), float(UNKNOWN_DEPTH_METERS)),
    )

    storageTexture(nodes.ground, grid.wrappedTexel, value).toStack()
    shoreRaw.element(index).assign(vec4(towards.mul(shoreWeight), distance.mul(shoreWeight), shoreWeight))
  })().compute(grid.count)
}

/**
 * One way of the shore's separable binomial blur: the distance to the nearest seed rises in scallops along a coast the
 * texels stair-step, so the surf's crests lie along the coast once smoothed.
 */
const createBlur = (
  grid: DepthCacheGrid,
  from: StorageBufferNode<'vec4'>,
  along: readonly [number, number],
  write: (value: Node<'vec4'>) => void,
): ComputeNode => {
  const { column, row, size } = grid

  return Fn(() => {
    const sum = vec4(0).toVar()

    for (const [offset, weight] of SHORE_BLUR) {
      const x = clamp(column.add(along[0] * offset) as never, 0, size - 1) as unknown as Node<'int'>
      const y = clamp(row.add(along[1] * offset) as never, 0, size - 1) as unknown as Node<'int'>

      sum.addAssign(from.element(y.mul(size).add(x)).mul(weight))
    }

    write(sum)
  })().compute(grid.count)
}

/**
 * Writes one texel of a strip copied from the draw target: its column and row in the wrapping textures.
 *
 * @internal
 */
export type StripTexelWriter = (column: Node<'int'>, row: Node<'int'>, texel: Node<'vec4'>) => void

/**
 * The strip being copied: its size in texels and the wrapping textures' texel of its south-west corner.
 *
 * @internal
 */
export interface StripUniforms {
  stripWidth: UniformNode<'int', number>
  stripHeight: UniformNode<'int', number>
  stripColumn: UniformNode<'int', number>
  stripRow: UniformNode<'int', number>
}

/**
 * A copy of the strip drawn into the target's top-left corner (its north edge in the first row, as WebGPU rasterises the
 * top of the view there) to the wrapping textures, rows counted from the south. One thread a texel of the strip.
 *
 * @internal
 */
export const createStripCopyKernel = (target: Texture, strip: StripUniforms, size: number, write: StripTexelWriter): ComputeNode => {
  const drawn = texture(target)
  const index = instanceIndex.toInt()
  const x = index.mod(strip.stripWidth)
  const y = index.div(strip.stripWidth)

  return Fn(() => {
    // The last workgroup runs past the strip.
    If(y.lessThan(strip.stripHeight), () => {
      const texel = drawn.load(ivec2(x, strip.stripHeight.sub(1).sub(y))) as unknown as Node<'vec4'>

      write(strip.stripColumn.add(x).mod(size) as unknown as Node<'int'>, strip.stripRow.add(y).mod(size) as unknown as Node<'int'>, texel)
    })
  })().compute(size * size)
}

/**
 * Where a point of the plane lies in the wrapping textures (`uv`), held half a texel inside the square so its edge
 * texels clamp as at a texture's edge, and whether it lies inside the square.
 *
 * @internal
 */
export const wrappedUv = (
  square: Pick<DepthCacheKernelNodes, 'halfSizeMeters' | 'centre' | 'originColumn' | 'originRow'>,
  texels: number,
  plane: Node<'vec2'>,
): { uv: Node<'vec2'>; inside: Node<'bool'> } => {
  const extent = square.halfSizeMeters.mul(2)
  // From the square's south-west corner, metres: small numbers, so the float keeps its precision.
  const local = plane.sub(square.centre).add(square.halfSizeMeters)
  const inside = local.x.greaterThan(0).and(local.x.lessThan(extent)).and(local.y.greaterThan(0)).and(local.y.lessThan(extent))
  const halfTexel = square.halfSizeMeters.div(texels)
  const held = clamp(local, halfTexel, extent.sub(halfTexel))
  const origin = vec2(float(square.originColumn), float(square.originRow)).div(texels)

  return { uv: fract(held.div(extent).add(origin)) as unknown as Node<'vec2'>, inside: inside as unknown as Node<'bool'> }
}
