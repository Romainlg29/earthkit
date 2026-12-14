import { compileInBackground, enableBackgroundCompilation, onBackgroundCompilationSettled } from '@earthkit/globe/rendering'
import { terrainElevationMeters, terrainWaterLevelMeters, terrainWaterMask } from '@earthkit/globe/nodes'
import { type Terrain, type TerrainTilesDrawing } from '@earthkit/globe'
import {
  Color,
  FloatType,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  OrthographicCamera,
  RenderTarget,
  RepeatWrapping,
  RGBAFormat,
  Vector2,
  type Object3D,
} from 'three'
import {
  abs,
  clamp,
  float,
  Fn,
  fract,
  If,
  instancedArray,
  instanceIndex,
  int,
  ivec2,
  max,
  min,
  select,
  smoothstep,
  storageTexture,
  texture,
  uint,
  uniform,
  vec2,
  vec4,
} from 'three/tsl'
import { MeshBasicNodeMaterial, NoBlending, StorageTexture, type ComputeNode, type Node, type StorageBufferNode, type WebGPURenderer } from 'three/webgpu'

import { ComputeCompilation } from './computeCompilation.js'
import type { WaveBathymetry } from './WaveBathymetry.js'
import type { WaveSurface } from './WaveSurface.js'

/** Texels of the cache across one cell of the mesh's outer ring. */
const WAVE_DEPTH_CACHE_TEXELS_PER_CELL = 8
/**
 * The least time between two refreshes for tiles alone (a tile shown or hidden), seconds; a move of the mesh refreshes at
 * once. Tiles change nearly every frame while the camera moves, and a refresh draws every tile again (a few milliseconds
 * of the CPU's frame): once a second keeps that off most frames, and finer tiles change the coast little.
 */
const WAVE_DEPTH_CACHE_REFRESH_SECONDS = 1
/** Height of the cache's camera over the wave plane, metres: above any coast. It sees down as far below. */
const CAMERA_HEIGHT_METERS = 10_000
/** The depth written where nothing is known, metres: deep enough that no wave is calmed. */
const UNKNOWN_DEPTH_METERS = 10_000
/** No shore found yet, in the jump flood's seeds. */
const NO_SEED = 0xffffffff

/** What the cache knows of the ground at a point of the wave plane. */
export interface WaveGround {
  /** 1 over water (as the terrain says), 0 over land and where no tile was drawn; 1 everywhere without a terrain. */
  water: Node<'float'>
  /**
   * The water's level over the wave plane, metres: sea level (`seaLevelOverPlaneMeters`) raised by the water's own level
   * where the terrain draws it elsewhere (a lake, a sea on the geoid).
   */
  surfaceMeters: Node<'float'>
  /** How far the seafloor lies below sea level, metres (0 on land; very deep where unknown); from the terrain's elevation. */
  depthMeters: Node<'float'>
  /** 1 where a tile was drawn into the cache, 0 where it knows nothing. */
  known: Node<'float'>
}

/** The seafloor's depth from the bathymetry (`Water.bathymetry`) at a point of the wave plane. */
export interface WaveSeafloorDepth {
  /** The seafloor's height over the bathymetry's sea level, metres: negative below it. */
  elevationMeters: Node<'float'>
  /** 1 where a bathymetry tile was drawn, 0 where it knows nothing (no bathymetry, a tile not loaded, off the cache). */
  known: Node<'float'>
}

/** Where the shore lies from a point of the wave plane, for the surf. */
export interface WaveShore {
  /** How far the nearest shore lies, metres: positive over water, negative over land. */
  distanceMeters: Node<'float'>
  /** Towards the nearest shore on the plane (east, north), unit: the way the surf runs. */
  towardsShore: Node<'vec2'>
  /** 1 where a shore was found in the cache, 0 where none is in reach (and outside it). */
  known: Node<'float'>
}

/**
 * Internal. A map of the ground under the wave mesh, drawn from above (Crest's "sea floor depth cache"): per texel, whether the
 * terrain is water there, the water's level and the seafloor's depth. The mesh reads it to draw only over water, at the
 * water's own level, and to calm its waves in the shallows; the terrain's sea gives way under the mesh by the same map, so
 * the two never leave a gap.
 *
 * The level is the water's own surface as the terrain gives it (`terrainWaterLevelMeters`): sea level for water from
 * elevation (a raster DEM, its seafloor drawn or flattened), the drawn height under a quantized mesh's mask, so a lake
 * below sea level (the Dead Sea) or a sea on the geoid comes out right. Only flat water counts: a coarse tile's coastal
 * triangles climb into the land under the mask, so the water near a coast takes the level of the nearest flat water
 * instead, and the land near the water takes it too, so the mesh does not climb the beach.
 *
 * It covers the mesh's outer ring and scrolls with it, as a clipmap (Crest's LOD data): its textures wrap round a fixed
 * extent of the plane (a point's texel is `fract(plane / extent)`), so when the ring moves (the camera crosses two of its
 * cells) only the strips it uncovered are drawn, at most two (an L), each from a camera over it alone, and the rest stays
 * where it is. The whole square is drawn again when the cells change size, the plane is laid again, the move is longer
 * than the square or tiles change (at most every `WAVE_DEPTH_CACHE_REFRESH_SECONDS`). Either way the shore pass runs
 * over the whole square after: twenty-two compute dispatches, after one or two copies of the strips drawn (four with the
 * bathymetry; outside `computeNodes`, so outside `gpuTimes`). Half floats, filtered: two samples a vertex (the ground and
 * the shore). It also keeps the distance and way to the nearest shore, for the surf.
 * @example
 * // no-check
 * // const cache = new WaveDepthCache(waveSurface, 2 * resolution) // made by `WaveMesh`
 */
export class WaveDepthCache {
  /**
   * Where the strips are drawn from above (into its top-left corner, `viewport`), the terrain's and then the bathymetry's
   * tiles, before each is copied into the wrapping square: water mask, the water's level and the elevation over sea level
   * (or the bathymetry's elevation), 1 where drawn.
   */
  readonly target: RenderTarget
  /** The terrain's tiles as drawn, wrapping round the square (row `y mod texels`, column `x mod texels` of the plane's texel). */
  protected readonly tiles: StorageBufferNode<'vec4'>
  /** What the mesh samples: water, the water's level over sea level (times `known`), `known` (1 where it is), depth. */
  readonly ground: StorageTexture
  /**
   * The nearest shore per texel, weighted by whether one was found (`w`): the offset to it on the plane (x, y, metres,
   * pointing to the land), the signed distance to it (z, metres, negative on land).
   */
  readonly shore: StorageTexture
  /**
   * The bathymetry's tiles as drawn from above, which the mesh samples: the elevation over its sea level (x, 0 where
   * nothing was drawn, so filtering blends it as weighted by `w`), 1 where a tile was drawn (w). Wraps as the others.
   */
  readonly seafloor: StorageTexture
  /** 1 once the bathymetry was drawn for the current place, 0 without one. */
  readonly bathymetryValid = uniform(0)
  readonly texels: number
  /** The cache's centre on the wave plane, metres east and north of the anchor: its edges on whole texels. */
  readonly centre = uniform(new Vector2())
  /** The texel of the wrapping textures that holds the square's south-west corner (`west mod texels`, `south mod texels`). */
  readonly originColumn = uniform(0, 'int')
  readonly originRow = uniform(0, 'int')
  /** Half its side, metres. */
  readonly halfSizeMeters = uniform(1)
  /** 1 once drawn for the current place; 0 when nothing could be drawn (no terrain): every point is then unknown. */
  readonly valid = uniform(0)
  protected readonly surface: WaveSurface
  protected readonly camera = new OrthographicCamera()
  protected readonly material = new MeshBasicNodeMaterial()
  protected readonly bathymetryMaterial = new MeshBasicNodeMaterial()
  // Cleared to nothing drawn (alpha 0); the bathymetry's also to elevation 0, so filtered it blends weighted by whether drawn.
  protected readonly tilesDrawing: TerrainTilesDrawing = { material: this.material, clearColor: CLEAR_COLOR, clearAlpha: 0 }
  protected readonly bathymetryDrawing: TerrainTilesDrawing = { material: this.bathymetryMaterial, clearColor: BATHYMETRY_CLEAR_COLOR, clearAlpha: 0 }
  protected readonly seaLevel = uniform(0)
  protected readonly bathymetrySeaLevel = uniform(0)
  protected readonly seafloorSampler
  /** The terrain's exaggeration: the terrain draws its water's level scaled by it, so the mesh's level is too. */
  protected readonly exaggeration = uniform(1)
  protected readonly sampler
  protected readonly shoreSampler
  protected readonly seeds: StorageBufferNode<'uint'>[]
  /** The shore before and between the passes of its blur. */
  protected readonly shoreBuffers: StorageBufferNode<'vec4'>[]
  /** The level of the nearest flat water (`WATER_LEVEL_STEPS` reach it), before and between its passes. */
  protected readonly shoreLevels: StorageBufferNode<'float'>[]
  protected readonly kernels: ComputeNode[]
  /** Copy a strip drawn into `target` to the wrapping `tiles`, or to the `seafloor`. */
  protected readonly copyTiles: ComputeNode
  protected readonly copySeafloor: ComputeNode
  /** Every kernel above, compiled in the background before the first draw of the cache. */
  protected readonly allKernels: readonly ComputeNode[]
  protected readonly compilation: ComputeCompilation
  /** The draw materials whose pipelines are ready (`compileInBackground`): a draw with another is skipped. */
  protected readonly compiledMaterials = new Set<MeshBasicNodeMaterial>()
  protected readonly stopListening: () => void
  /** The strip being copied: its size in texels and the wrapping textures' texel of its south-west corner. */
  protected readonly stripWidth = uniform(1, 'int')
  protected readonly stripHeight = uniform(1, 'int')
  protected readonly stripColumn = uniform(0, 'int')
  protected readonly stripRow = uniform(0, 'int')
  /** The strips to draw, as `planStrips` laid them: texels of the plane (west, south) and their size. */
  protected readonly strips: WaveDepthCacheStrip[] = [
    { west: 0, south: 0, width: 0, height: 0 },
    { west: 0, south: 0, width: 0, height: 0 },
  ]

  protected stripCount = 0
  /** The square's south-west corner as last laid, in texels of the plane (`Infinity`: never). */
  protected laidWest = Infinity
  protected laidSouth = Infinity
  protected laidHalfSizeMeters = -1
  protected laidAnchorVersion = -1
  protected laidSeaLevelMeters = Number.NaN
  protected laidBathymetrySeaLevelMeters = Number.NaN
  protected laidExaggeration = Number.NaN
  protected laidTilesVersion = -1
  protected laidTerrain: Terrain | null = null
  protected laidAtMilliseconds = -Infinity
  protected laidBathymetryVersion = -1
  protected laidBathymetry: WaveBathymetry | null = null
  protected versionValue = 0

  /** Counts the redraws (whole or strips): what reads the cache whole (the surf's refraction) reads it again when it changes. */
  get version(): number {
    return this.versionValue
  }

  constructor(surface: WaveSurface, cellsAcross: number) {
    this.surface = surface
    const size = cellsAcross * WAVE_DEPTH_CACHE_TEXELS_PER_CELL

    this.texels = size
    // Full floats: the shores' heights keep their centimetres up a mountain lake (only loaded, never filtered).
    this.target = new RenderTarget(size, size, { type: FloatType, format: RGBAFormat, generateMipmaps: false, depthBuffer: true })
    this.target.texture.name = 'WaveDepthCacheTiles'
    this.ground = createWrappingTexture(size, 'WaveDepthCache')
    this.shore = createWrappingTexture(size, 'WaveDepthCacheShore')
    // Half floats: depths to a few metres at most (bathymetry is rarely finer than 100 m), and filterable.
    this.seafloor = createWrappingTexture(size, 'WaveDepthCacheBathymetry')
    this.tiles = instancedArray(size * size, 'vec4')
    this.camera.matrixAutoUpdate = false
    this.camera.matrixWorldAutoUpdate = false
    this.material.name = 'WaveDepthCache'
    this.material.blending = NoBlending
    this.material.outputNode = vec4(
      terrainWaterMask,
      terrainWaterLevelMeters.mul(this.exaggeration).sub(this.seaLevel),
      terrainElevationMeters.sub(this.seaLevel),
      1,
    )
    this.bathymetryMaterial.name = 'WaveDepthCacheBathymetry'
    this.bathymetryMaterial.blending = NoBlending
    this.bathymetryMaterial.outputNode = vec4(terrainElevationMeters.sub(this.bathymetrySeaLevel), 0, 0, 1)
    this.seafloorSampler = texture(this.seafloor)
    this.sampler = texture(this.ground)
    this.shoreSampler = texture(this.shore)
    this.seeds = [instancedArray(size * size, 'uint'), instancedArray(size * size, 'uint')]
    this.shoreBuffers = [instancedArray(size * size, 'vec4'), instancedArray(size * size, 'vec4')]
    this.shoreLevels = [instancedArray(size * size, 'float'), instancedArray(size * size, 'float')]
    this.kernels = this.createKernels(size)
    this.copyTiles = this.createCopyKernel(size, (column, row, texel) => {
      this.tiles.element(row.mul(size).add(column)).assign(texel)
    })
    this.copySeafloor = this.createCopyKernel(size, (column, row, texel) => {
      storageTexture(this.seafloor, ivec2(column, row), texel).toStack()
    })
    this.allKernels = [...this.kernels, this.copyTiles, this.copySeafloor]
    this.compilation = new ComputeCompilation(surface.compilationHooks)
    // The tiles' draws into the cache compile in the background too, until their first draw (later shaders compile at
    // once, as before): skipped meanwhile, the cache stays invalid and is drawn whole once the pipeline is ready.
    for (const material of [this.material, this.bathymetryMaterial]) {
      compileInBackground(material, {
        onlyBeforeFirstDraw: true,
        onReady: () => {
          this.compiledMaterials.add(material)
          this.laidHalfSizeMeters = -1
          surface.compilationHooks.onReady?.()
        },
      })
    }

    // A tile whose own shader (another geometry, another material's position) still compiled in the background was
    // skipped in a draw after the first: drawn whole again as compiles settle, while the earth loads.
    this.stopListening = onBackgroundCompilationSettled(() => {
      if (this.compiledMaterials.size > 0) this.laidHalfSizeMeters = -1
    })
  }

  /**
   * A copy of the strip drawn into `target`'s top-left corner (its north edge in the first row, as WebGPU rasterises the
   * top of the view there) to the wrapping textures, rows counted from the south. One thread a texel of the strip.
   */
  protected createCopyKernel(size: number, write: (column: Node<'int'>, row: Node<'int'>, texel: Node<'vec4'>) => void): ComputeNode {
    const drawn = texture(this.target.texture)
    const index = instanceIndex.toInt()
    const x = index.mod(this.stripWidth)
    const y = index.div(this.stripWidth)

    return Fn(() => {
      // The last workgroup runs past the strip.
      If(y.lessThan(this.stripHeight), () => {
        const texel = drawn.load(ivec2(x, this.stripHeight.sub(1).sub(y))) as unknown as Node<'vec4'>

        write(this.stripColumn.add(x).mod(size) as unknown as Node<'int'>, this.stripRow.add(y).mod(size) as unknown as Node<'int'>, texel)
      })
    })().compute(size * size)
  }

  /**
   * The shore pass: the water's level spread from its flat parts, seeds where water meets land, a jump flood carrying each
   * texel its nearest seed, then the ground texture and the way to the shore.
   */
  protected createKernels(size: number): ComputeNode[] {
    const count = size * size
    const index = instanceIndex.toInt()
    // The pass works on the square, from its south-west corner (rows from the south, as the ground texture's, sampled with
    // v northwards); the wrapping tiles and textures hold that corner at the origin's texel.
    const column = index.mod(size)
    const row = index.div(size)
    const wrappedColumn = (x: Node<'int'>) => this.originColumn.add(x).mod(size) as unknown as Node<'int'>
    const wrappedRow = (y: Node<'int'>) => this.originRow.add(y).mod(size) as unknown as Node<'int'>
    const load = (x: Node<'int'>, y: Node<'int'>) =>
      this.tiles.element(
        wrappedRow(clamp(y as never, 0, size - 1) as never)
          .mul(size)
          .add(wrappedColumn(clamp(x as never, 0, size - 1) as never)),
      ) as unknown as Node<'vec4'>
    // Where this texel of the square lies in the wrapping textures.
    const wrappedTexel = ivec2(wrappedColumn(column as never), wrappedRow(row as never))
    // The tiles, with the cracks between them filled (`fill`). Lent by the blur, which only writes after the resolve.
    const filled = this.shoreBuffers[1]!
    const read = (x: Node<'int'>, y: Node<'int'>) =>
      filled.element(
        clamp(y as never, 0, size - 1)
          .mul(size)
          .add(clamp(x as never, 0, size - 1) as never),
      ) as unknown as Node<'vec4'>
    const isWater = (texel: Node<'vec4'>) => texel.w.greaterThan(0.5).and(texel.x.greaterThanEqual(0.5))
    const isLand = (texel: Node<'vec4'>) => texel.w.greaterThan(0.5).and(texel.x.lessThan(0.5))
    const [first] = this.seeds as [StorageBufferNode<'uint'>, StorageBufferNode<'uint'>]

    // Neighbouring tiles of different detail leave cracks a texel wide that no tile draws, along two of their edges. Taken
    // as unknown, they would cut a line of open sea out of the water mask: each is filled from a drawn neighbour.
    const fill = Fn(() => {
      const here = load(column, row)
      const east = load(column.add(1), row)
      const west = load(column.sub(1), row)
      const north = load(column, row.add(1))
      const south = load(column, row.sub(1))
      const drawn = (texel: Node<'vec4'>) => texel.w.greaterThan(0.5)

      filled.element(index).assign(select(drawn(here), here, select(drawn(east), east, select(drawn(west), west, select(drawn(north), north, south)))))
    })().compute(count)

    const seed = Fn(() => {
      const here = read(column, row) as unknown as Node<'vec4'>
      const shore = isWater(here).and(
        isLand(read(column.add(1), row) as unknown as Node<'vec4'>)
          .or(isLand(read(column.sub(1), row) as unknown as Node<'vec4'>))
          .or(isLand(read(column, row.add(1)) as unknown as Node<'vec4'>))
          .or(isLand(read(column, row.sub(1)) as unknown as Node<'vec4'>)),
      )

      first.element(index).assign(select(shore, uint(row).mul(65536).add(uint(column)), uint(NO_SEED)))
    })().compute(count)

    const metresPerTexel = this.halfSizeMeters.mul(2 / size)
    const planeOf = (x: Node<'float'>, y: Node<'float'>) => vec2(x.add(0.5), y.add(0.5)).mul(metresPerTexel).sub(this.halfSizeMeters).add(this.centre)
    // The water's level, from its flat parts only. A quantized mesh's coastal triangles climb into the land under its
    // water mask, the more the coarser the tile, so the last water texels can stand metres above the sea; skirts in the
    // cracks between tiles hold their top's level. Flat water (each neighbour water within a few centimetres) is the
    // water's surface: a raster DEM's sea (all at sea level, its seafloor drawn or flattened), a quantized mesh's sea on
    // the geoid, a lake.
    const levelsFirst = this.shoreLevels[0]!
    const flatMeters = max(metresPerTexel.mul(FLAT_WATER_SLOPE), FLAT_WATER_METERS)
    const levelInit = Fn(() => {
      const here = read(column, row)
      const level = here.y
      const flatTo = (texel: Node<'vec4'>) => isWater(texel).and(abs(texel.y.sub(level)).lessThanEqual(flatMeters))
      const flat = isWater(here)
        .and(flatTo(read(column.add(1), row)))
        .and(flatTo(read(column.sub(1), row)))
        .and(flatTo(read(column, row.add(1))))
        .and(flatTo(read(column, row.sub(1))))

      levelsFirst.element(index).assign(select(flat, level, float(NO_LEVEL)))
    })().compute(count)
    // Spread to every texel without one (water near the coasts, and the land beside them) in passes of doubling steps:
    // each takes the lowest level found at the step, so the nearest flat water wins, out to 63 texels.
    const levelSteps: ComputeNode[] = []
    let levelSource = 0

    for (const step of WATER_LEVEL_STEPS) {
      const from = this.shoreLevels[levelSource]!
      const to = this.shoreLevels[1 - levelSource]!

      levelSteps.push(
        Fn(() => {
          const level = from.element(index).toVar()

          If(level.greaterThan(NO_LEVEL / 2), () => {
            for (const ox of [-step, 0, step]) {
              for (const oy of [-step, 0, step]) {
                if (ox === 0 && oy === 0) continue

                const x = clamp(column.add(ox) as never, 0, size - 1) as unknown as Node<'int'>
                const y = clamp(row.add(oy) as never, 0, size - 1) as unknown as Node<'int'>

                level.assign(min(level, from.element(y.mul(size).add(x))))
              }
            }
          })
          to.element(index).assign(level)
        })().compute(count),
      )
      levelSource = 1 - levelSource
    }

    const levels = this.shoreLevels[levelSource]!

    const steps: ComputeNode[] = []
    let source = 0

    for (let step = 2 ** Math.ceil(Math.log2(size)) / 2; step >= 1; step /= 2) {
      const from = this.seeds[source]!
      const to = this.seeds[1 - source]!

      steps.push(
        Fn(() => {
          const best = from.element(index).toVar()
          const bestDistance = float(1e12).toVar()

          If(best.notEqual(uint(NO_SEED)), () => {
            const dx = float(best.mod(65536)).sub(float(column))
            const dy = float(best.div(65536)).sub(float(row))

            bestDistance.assign(dx.mul(dx).add(dy.mul(dy)))
          })
          for (const ox of [-step, 0, step]) {
            for (const oy of [-step, 0, step]) {
              if (ox === 0 && oy === 0) continue

              const x = column.add(ox)
              const y = row.add(oy)

              If(x.greaterThanEqual(0).and(x.lessThan(size)).and(y.greaterThanEqual(0)).and(y.lessThan(size)), () => {
                const candidate = from.element(y.mul(size).add(x))

                If(candidate.notEqual(uint(NO_SEED)), () => {
                  const dx = float(candidate.mod(65536)).sub(float(column))
                  const dy = float(candidate.div(65536)).sub(float(row))
                  const distance = dx.mul(dx).add(dy.mul(dy))

                  If(distance.lessThan(bestDistance), () => {
                    bestDistance.assign(distance)
                    best.assign(candidate)
                  })
                })
              })
            }
          }

          to.element(index).assign(best)
        })().compute(count),
      )
      source = 1 - source
    }

    const nearest = this.seeds[source]!

    const shoreRaw = this.shoreBuffers[0]!
    const shoreBlurred = this.shoreBuffers[1]!
    const resolve = Fn(() => {
      const here = read(column, row) as unknown as Node<'vec4'>
      const drawn = here.w.greaterThan(0.5)
      const shoreSeed = nearest.element(index)
      const found = shoreSeed.notEqual(uint(NO_SEED)).and(drawn)
      const towards = vec2(0).toVar()
      const distance = float(0).toVar()

      If(found, () => {
        const shoreColumn = int(shoreSeed.mod(65536))
        const shoreRow = int(shoreSeed.div(65536))
        const shorePlane = planeOf(float(shoreColumn), float(shoreRow))
        const herePlane = planeOf(float(column), float(row))
        // The shore lies half a texel past its seed, the last water texel. On land the seed is the nearest water: the
        // offset turns round, so it points inland on both sides and the distance changes sign.
        const offset = shorePlane.sub(herePlane)
        const water = isWater(here)
        const reach = offset.length().add(metresPerTexel.mul(0.5))

        towards.assign(select(water, offset, offset.negate()))
        distance.assign(select(water, reach, reach.negate()))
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

      storageTexture(this.ground, wrappedTexel, value).toStack()
      shoreRaw.element(index).assign(vec4(towards.mul(shoreWeight), distance.mul(shoreWeight), shoreWeight))
    })().compute(count)

    // The distance to the nearest seed rises in scallops along a coast the texels stair-step: smoothed over a few texels
    // (a separable binomial blur), the surf's crests lie along the coast instead.
    const blur = (from: StorageBufferNode<'vec4'>, along: [number, number], write: (value: Node<'vec4'>) => void) =>
      Fn(() => {
        const sum = vec4(0).toVar()

        for (const [offset, weight] of SHORE_BLUR) {
          const x = clamp(column.add(along[0] * offset) as never, 0, size - 1) as unknown as Node<'int'>
          const y = clamp(row.add(along[1] * offset) as never, 0, size - 1) as unknown as Node<'int'>

          sum.addAssign(from.element(y.mul(size).add(x)).mul(weight))
        }

        write(sum)
      })().compute(count)
    const across = blur(shoreRaw, [1, 0], value => shoreBlurred.element(index).assign(value))
    const down = blur(shoreBlurred, [0, 1], value => storageTexture(this.shore, wrappedTexel, value).toStack())

    return [fill, seed, levelInit, ...levelSteps, ...steps, resolve, across, down]
  }

  /**
   * Draws the cache again if the mesh moved (`centre`, `halfSizeMeters`, given in plane metres) or the tiles changed: the
   * strips the move uncovered, or the whole square. `earth` is the object whose frame is ECEF.
   */
  update(
    renderer: WebGPURenderer | undefined,
    terrain: Terrain | null,
    earth: Object3D,
    centre: Vector2,
    halfSizeMeters: number,
    bathymetry: WaveBathymetry | null = null,
  ): void {
    // Nothing drawn until the kernels compiled in the background: the depth is unknown (`valid` 0) meanwhile.
    if (renderer !== undefined && !this.compilation.ready(renderer, this.allKernels)) return

    const { surface, texels } = this
    const texelMeters = (2 * halfSizeMeters) / texels
    // On whole texels, so the strips drawn at different times line up texel for texel.
    const west = Math.round((centre.x - halfSizeMeters) / texelMeters)
    const south = Math.round((centre.y - halfSizeMeters) / texelMeters)
    const exaggeration = terrain?.exaggeration ?? 1
    const bathymetrySeaLevelMeters = bathymetry?.seaLevelMeters ?? 0
    const reframed =
      halfSizeMeters !== this.laidHalfSizeMeters ||
      surface.anchorVersion !== this.laidAnchorVersion ||
      surface.seaLevelMeters !== this.laidSeaLevelMeters ||
      bathymetrySeaLevelMeters !== this.laidBathymetrySeaLevelMeters ||
      exaggeration !== this.laidExaggeration ||
      terrain !== this.laidTerrain ||
      bathymetry !== this.laidBathymetry
    const moved = west !== this.laidWest || south !== this.laidSouth
    const now = performance.now()
    const settled = now - this.laidAtMilliseconds >= WAVE_DEPTH_CACHE_REFRESH_SECONDS * 1000
    const tilesChanged = terrain !== null && terrain.visibleTilesVersion !== this.laidTilesVersion && settled
    const bathymetryChanged = bathymetry !== null && bathymetry.terrain.visibleTilesVersion !== this.laidBathymetryVersion && settled

    if (!reframed && !moved && !tilesChanged && !bathymetryChanged) return

    // Nothing kept to scroll (never drawn, or nothing could be), or nothing of it still in place.
    const far = Math.abs(west - this.laidWest) >= texels || Math.abs(south - this.laidSouth) >= texels
    const whole = reframed || tilesChanged || bathymetryChanged || far || this.valid.value === 0

    this.planStrips(whole, west, south)
    this.laidWest = west
    this.laidSouth = south
    this.laidHalfSizeMeters = halfSizeMeters
    this.laidAnchorVersion = surface.anchorVersion
    this.laidSeaLevelMeters = surface.seaLevelMeters
    this.laidBathymetrySeaLevelMeters = bathymetrySeaLevelMeters
    this.laidExaggeration = exaggeration
    this.laidTerrain = terrain
    this.laidBathymetry = bathymetry
    this.centre.value.set(west * texelMeters + halfSizeMeters, south * texelMeters + halfSizeMeters)
    this.halfSizeMeters.value = halfSizeMeters
    this.originColumn.value = wrap(west, texels)
    this.originRow.value = wrap(south, texels)
    if (renderer === undefined || terrain === null) {
      this.valid.value = 0
      this.bathymetryValid.value = 0

      return
    }

    // A refresh of the whole square is what the tiles' interval waits for; a strip refreshes only itself.
    if (whole) {
      this.laidAtMilliseconds = now
      this.laidTilesVersion = terrain.visibleTilesVersion
      if (bathymetry !== null) this.laidBathymetryVersion = bathymetry.terrain.visibleTilesVersion
    }

    this.seaLevel.value = surface.seaLevelMeters
    this.exaggeration.value = exaggeration
    this.bathymetrySeaLevel.value = bathymetrySeaLevelMeters
    // The bathymetry's strips only add to a square drawn whole before.
    let bathymetryDrawn = bathymetry !== null && (whole || this.bathymetryValid.value === 1)
    let drawn = true

    for (let index = 0; index < this.stripCount && drawn; index++) {
      const strip = this.strips[index]!

      this.layCamera(earth, strip, texelMeters)
      this.target.viewport.set(0, 0, strip.width, strip.height)
      // Cleared to nothing drawn (alpha 0).
      drawn = terrain.renderTiles(renderer, this.camera, this.target, this.tilesDrawing)
      if (drawn) this.copyStrip(renderer, this.copyTiles, strip)

      if (drawn && bathymetryDrawn) {
        // Cleared to nothing drawn, elevation 0: filtered, the elevation blends weighted by whether drawn.
        bathymetryDrawn = bathymetry!.terrain.renderTiles(renderer, this.camera, this.target, this.bathymetryDrawing)
        if (bathymetryDrawn) this.copyStrip(renderer, this.copySeafloor, strip)
      }
    }

    this.target.viewport.set(0, 0, texels, texels)
    // A draw skipped while its material compiles drew nothing: invalid until it is ready, which draws the whole square.
    if (!this.materialReady(renderer, this.material) || (bathymetryDrawn && !this.materialReady(renderer, this.bathymetryMaterial))) {
      this.valid.value = 0
      this.bathymetryValid.value = 0

      return
    }

    if (drawn) {
      void renderer.compute(this.kernels)
      this.versionValue++
    }

    this.valid.value = drawn ? 1 : 0
    this.bathymetryValid.value = drawn && bathymetryDrawn ? 1 : 0
  }

  /**
   * Lays `strips` for a square whose south-west corner moves to `west`, `south` (texels of the plane): the whole square,
   * or the columns and then the rows the move uncovered (an L, without overlap).
   */
  protected planStrips(whole: boolean, west: number, south: number): void {
    const { texels, strips } = this

    if (whole) {
      setStrip(strips[0]!, west, south, texels, texels)
      this.stripCount = 1

      return
    }

    const eastward = west - this.laidWest
    const northward = south - this.laidSouth
    let count = 0

    if (eastward !== 0) setStrip(strips[count++]!, eastward > 0 ? this.laidWest + texels : west, south, Math.abs(eastward), texels)

    if (northward !== 0) {
      setStrip(
        strips[count++]!,
        Math.max(west, this.laidWest),
        northward > 0 ? this.laidSouth + texels : south,
        texels - Math.abs(eastward),
        Math.abs(northward),
      )
    }

    this.stripCount = count
  }

  /** Lays the camera over `strip`, looking down: its view fills the strip's texels in `target`'s top-left corner. */
  protected layCamera(earth: Object3D, strip: WaveDepthCacheStrip, texelMeters: number): void {
    const { camera } = this
    const halfWidthMeters = (strip.width * texelMeters) / 2
    const halfHeightMeters = (strip.height * texelMeters) / 2

    camera.left = -halfWidthMeters
    camera.right = halfWidthMeters
    camera.top = halfHeightMeters
    camera.bottom = -halfHeightMeters
    camera.near = 1
    camera.far = 2 * CAMERA_HEIGHT_METERS
    camera.updateProjectionMatrix()
    // Over the strip's centre, axes along the plane's (x east, y north, z up).
    const x = strip.west * texelMeters + halfWidthMeters
    const y = strip.south * texelMeters + halfHeightMeters

    camera.matrixWorld.multiplyMatrices(earth.matrixWorld, this.surface.planeFrame).multiply(scratchMatrix.makeTranslation(x, y, CAMERA_HEIGHT_METERS))
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert()
  }

  /** Copies the strip just drawn into `target` to its place in the wrapping textures, with `kernel`. */
  protected copyStrip(renderer: WebGPURenderer, kernel: ComputeNode, strip: WaveDepthCacheStrip): void {
    this.stripWidth.value = strip.width
    this.stripHeight.value = strip.height
    this.stripColumn.value = wrap(strip.west, this.texels)
    this.stripRow.value = wrap(strip.south, this.texels)
    kernel.count = strip.width * strip.height
    void renderer.compute(kernel)
  }

  /**
   * The texel of the wrapping textures (column, row from the south) that holds a point of the plane, as the samplers
   * read it there (the nearest); false outside the square.
   */
  texelOf(plane: Vector2, target: Vector2): boolean {
    const halfSizeMeters = this.halfSizeMeters.value
    const texelMeters = (2 * halfSizeMeters) / this.texels
    const x = Math.floor((plane.x - this.centre.value.x + halfSizeMeters) / texelMeters)
    const y = Math.floor((plane.y - this.centre.value.y + halfSizeMeters) / texelMeters)

    if (x < 0 || y < 0 || x >= this.texels || y >= this.texels) return false

    target.set(wrap(this.originColumn.value + x, this.texels), wrap(this.originRow.value + y, this.texels))

    return true
  }

  /**
   * Where a point of the plane lies in the wrapping textures (`uv`), held half a texel inside the square so its edge
   * texels clamp as at a texture's edge, and whether it lies inside the square.
   */
  protected wrappedUv(plane: Node<'vec2'>): { uv: Node<'vec2'>; inside: Node<'bool'> } {
    const extent = this.halfSizeMeters.mul(2)
    // From the square's south-west corner, metres: small numbers, so the float keeps its precision.
    const local = plane.sub(this.centre).add(this.halfSizeMeters)
    const inside = local.x.greaterThan(0).and(local.x.lessThan(extent)).and(local.y.greaterThan(0)).and(local.y.lessThan(extent))
    const halfTexel = this.halfSizeMeters.div(this.texels)
    const held = clamp(local, halfTexel, extent.sub(halfTexel))
    const origin = vec2(float(this.originColumn), float(this.originRow)).div(this.texels)

    return { uv: fract(held.div(extent).add(origin)) as unknown as Node<'vec2'>, inside: inside as unknown as Node<'bool'> }
  }

  /**
   * The bathymetry's seafloor at a point of the plane, in any shader stage: filtered, so its height and whether it is
   * known blend across the edge of the tiles loaded.
   */
  sampleSeafloor(plane: Node<'vec2'>): WaveSeafloorDepth {
    const { uv, inside } = this.wrappedUv(plane)
    const texel = this.seafloorSampler.sample(uv).level(float(0))
    const known = texel.w.mul(this.bathymetryValid).mul(select(inside, float(1), float(0)))

    return {
      elevationMeters: texel.x.div(max(texel.w, 1e-4)) as unknown as Node<'float'>,
      known: smoothstep(0.5, 1, known) as unknown as Node<'float'>,
    }
  }

  /**
   * The ground at a point of the plane, in any shader stage. `seaLevelOverPlaneMeters` is where sea level lies over the
   * plane there (it curves away from it with the Earth): the water's level is that, raised by the cache's.
   */
  sample(plane: Node<'vec2'>, seaLevelOverPlaneMeters: Node<'float'>): WaveGround {
    const { uv, inside } = this.wrappedUv(plane)
    const texel = this.sampler.sample(uv).level(float(0))
    const trusted = this.valid.mul(select(inside, float(1), float(0)))

    // Levels come weighted by whether they are known, so filtering blends towards sea level where they are not.
    return {
      water: float(1).add(texel.x.sub(1).mul(trusted)) as unknown as Node<'float'>,
      surfaceMeters: seaLevelOverPlaneMeters.add(texel.y.mul(trusted)) as unknown as Node<'float'>,
      depthMeters: float(UNKNOWN_DEPTH_METERS).add(texel.w.sub(UNKNOWN_DEPTH_METERS).mul(trusted)) as unknown as Node<'float'>,
      known: trusted as unknown as Node<'float'>,
    }
  }

  /**
   * The nearest shore from a point of the plane, in any shader stage: filtered, so the distance and the way to the shore
   * turn smoothly round a headland or into a bay. Unknown (`known` 0) where no shore is in reach.
   */
  sampleShore(plane: Node<'vec2'>): WaveShore {
    const { uv, inside } = this.wrappedUv(plane)
    const texel = this.shoreSampler.sample(uv).level(float(0))
    const found = texel.w.mul(this.valid).mul(select(inside, float(1), float(0)))
    const towards = texel.xy

    return {
      distanceMeters: texel.z.div(max(texel.w, 1e-4)) as unknown as Node<'float'>,
      towardsShore: towards.div(max(towards.length(), 1e-6)) as unknown as Node<'vec2'>,
      known: smoothstep(0.5, 1, found) as unknown as Node<'float'>,
    }
  }

  /** The shore pass's compute nodes, as dispatched together: for GPU timings. */
  get computeNodes(): readonly ComputeNode[] {
    return this.kernels
  }

  /** Whether a draw with `material` draws: its pipeline compiled, or the renderer compiles none in the background. */
  protected materialReady(renderer: WebGPURenderer, material: MeshBasicNodeMaterial): boolean {
    return this.compiledMaterials.has(material) || !enableBackgroundCompilation(renderer)
  }

  /**
   * True once its kernels compiled, starting them in the background on the first call (`update` does too): the mesh waits
   * for it, so it never shows without its shores.
   */
  compiled(renderer: WebGPURenderer): boolean {
    // Not the bathymetry's draws: its tiles may never load, and the cache stands in without them.
    return this.compilation.ready(renderer, this.allKernels) && this.materialReady(renderer, this.material)
  }

  dispose(): void {
    this.stopListening()
    this.compilation.afterCompile(() => this.disposeResources())
  }

  protected disposeResources(): void {
    for (const kernel of this.kernels) kernel.dispose()

    this.copyTiles.dispose()
    this.copySeafloor.dispose()
    this.tiles.value.dispose()
    for (const seeds of this.seeds) seeds.value.dispose()

    for (const buffer of this.shoreBuffers) buffer.value.dispose()

    for (const levels of this.shoreLevels) levels.value.dispose()

    this.target.dispose()
    this.ground.dispose()
    this.shore.dispose()
    this.seafloor.dispose()
    this.material.dispose()
    this.bathymetryMaterial.dispose()
  }
}

/** A rectangle of the plane's texels the cache draws: its south-west corner (column, row) and its size. */
export interface WaveDepthCacheStrip {
  west: number
  south: number
  width: number
  height: number
}

const setStrip = (strip: WaveDepthCacheStrip, west: number, south: number, width: number, height: number): void => {
  strip.west = west
  strip.south = south
  strip.width = width
  strip.height = height
}

/** `value` modulo `size`, from 0 to `size` - 1 for negative values too. */
const wrap = (value: number, size: number): number => {
  return ((value % size) + size) % size
}

/** A half float texture the shore pass writes, filtered and wrapping round the square. */
const createWrappingTexture = (size: number, name: string): StorageTexture => {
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

const CLEAR_COLOR = new Color(1, 0, 0)
const BATHYMETRY_CLEAR_COLOR = new Color(0, 0, 0)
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
const scratchMatrix = new Matrix4()
