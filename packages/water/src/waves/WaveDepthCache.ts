import { compileInBackground, enableBackgroundCompilation, onBackgroundCompilationSettled } from '@earthkit/globe/rendering'
import { terrainElevationMeters, terrainWaterLevelMeters, terrainWaterMask } from '@earthkit/globe/nodes'
import { type Terrain, type TerrainTilesDrawing } from '@earthkit/globe'
import { Color, FloatType, Matrix4, OrthographicCamera, RenderTarget, RGBAFormat, Vector2, type Object3D } from 'three'
import { float, instancedArray, ivec2, max, select, smoothstep, storageTexture, texture, uniform, vec4 } from 'three/tsl'
import { MeshBasicNodeMaterial, NoBlending, type StorageTexture, type ComputeNode, type Node, type StorageBufferNode, type WebGPURenderer } from 'three/webgpu'

import { ComputeCompilation } from './computeCompilation.js'
import {
  createDepthCacheKernels,
  createStripCopyKernel,
  createWrappingTexture,
  UNKNOWN_DEPTH_METERS,
  wrappedUv,
  type StripTexelWriter,
} from './depthCacheKernels.js'
import type { WaveDepthCacheSource, WaveDepthCacheStrip, WaveGround, WaveSeafloorDepth, WaveShore } from './depthCacheTypes.js'
import type { WaveBathymetry } from './WaveBathymetry.js'
import type { WaveSurface } from './WaveSurface.js'

export type { WaveDepthCacheSource, WaveDepthCacheStrip, WaveGround, WaveSeafloorDepth, WaveShore } from './depthCacheTypes.js'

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

/**
 * Internal. A map of the ground under the wave mesh, drawn from above (Crest's "sea floor depth cache"): per texel, whether
 * the terrain is water there, the water's level, the seafloor's depth and the way to the nearest shore. It scrolls with
 * the mesh's outer ring as a clipmap. See docs/spike/SPIKE.md, "WaveDepthCache: the ground under the wave mesh".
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
  /** Clears to nothing drawn (alpha 0); the bathymetry's also to elevation 0, so filtered it blends weighted by whether drawn. */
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
  /** The side of a texel as last laid, metres. */
  protected laidTexelMeters = 1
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
  protected createCopyKernel(size: number, write: StripTexelWriter): ComputeNode {
    const strip = { stripWidth: this.stripWidth, stripHeight: this.stripHeight, stripColumn: this.stripColumn, stripRow: this.stripRow }

    return createStripCopyKernel(this.target.texture, strip, size, write)
  }

  /**
   * The shore pass: the water's level spread from its flat parts, seeds where water meets land, a jump flood carrying each
   * texel its nearest seed, then the ground texture and the way to the shore.
   */
  protected createKernels(size: number): ComputeNode[] {
    return createDepthCacheKernels(
      {
        tiles: this.tiles,
        seeds: this.seeds,
        shoreBuffers: this.shoreBuffers,
        shoreLevels: this.shoreLevels,
        ground: this.ground,
        shore: this.shore,
        originColumn: this.originColumn,
        originRow: this.originRow,
        halfSizeMeters: this.halfSizeMeters,
        centre: this.centre,
      },
      size,
    )
  }

  /**
   * Draws the cache again if the mesh moved (`centre`, `halfSizeMeters`, given in plane metres) or the tiles changed: the
   * strips the move uncovered, or the whole square.
   *
   * @hot
   */
  update(source: WaveDepthCacheSource, centre: Vector2, halfSizeMeters: number): void {
    const { renderer, terrain } = source

    // Nothing drawn until the kernels compiled in the background: the depth is unknown (`valid` 0) meanwhile.
    if (renderer !== undefined && !this.compilation.ready(renderer, this.allKernels)) return

    const { texels } = this
    const texelMeters = (2 * halfSizeMeters) / texels
    // On whole texels, so the strips drawn at different times line up texel for texel.
    const west = Math.round((centre.x - halfSizeMeters) / texelMeters)
    const south = Math.round((centre.y - halfSizeMeters) / texelMeters)
    const now = performance.now()
    const reframed = this.reframed(source, halfSizeMeters)
    const moved = west !== this.laidWest || south !== this.laidSouth
    const tilesChanged = this.tilesChanged(source, now)

    if (!reframed && !moved && !tilesChanged) return

    // Nothing kept to scroll (never drawn, or nothing could be), or nothing of it still in place.
    const far = Math.abs(west - this.laidWest) >= texels || Math.abs(south - this.laidSouth) >= texels
    const whole = reframed || tilesChanged || far || this.valid.value === 0

    this.planStrips(whole, west, south)
    this.lay(source, west, south, halfSizeMeters)
    if (renderer === undefined || terrain === null) {
      this.valid.value = 0
      this.bathymetryValid.value = 0

      return
    }

    // A refresh of the whole square is what the tiles' interval waits for; a strip refreshes only itself.
    if (whole) this.markRefreshed(terrain, source.bathymetry ?? null, now)

    this.seaLevel.value = this.laidSeaLevelMeters
    this.exaggeration.value = this.laidExaggeration
    this.bathymetrySeaLevel.value = this.laidBathymetrySeaLevelMeters
    this.drawStrips(renderer, terrain, source, whole)
  }

  /**
   * Keeps when the square was last drawn whole and for which tiles.
   *
   * @hot
   */
  protected markRefreshed(terrain: Terrain, bathymetry: WaveBathymetry | null, now: number): void {
    this.laidAtMilliseconds = now
    this.laidTilesVersion = terrain.visibleTilesVersion
    if (bathymetry !== null) this.laidBathymetryVersion = bathymetry.terrain.visibleTilesVersion
  }

  /**
   * Whether the square must be drawn whole for what changed besides the tiles and the move: its size, the plane, the sea
   * levels, the exaggeration, the terrain or the bathymetry.
   *
   * @hot
   */
  protected reframed(source: WaveDepthCacheSource, halfSizeMeters: number): boolean {
    const { terrain, bathymetry = null } = source
    const { surface } = this

    return (
      halfSizeMeters !== this.laidHalfSizeMeters ||
      surface.anchorVersion !== this.laidAnchorVersion ||
      surface.seaLevelMeters !== this.laidSeaLevelMeters ||
      (bathymetry?.seaLevelMeters ?? 0) !== this.laidBathymetrySeaLevelMeters ||
      (terrain?.exaggeration ?? 1) !== this.laidExaggeration ||
      terrain !== this.laidTerrain ||
      bathymetry !== this.laidBathymetry
    )
  }

  /**
   * Whether the terrain's or the bathymetry's tiles changed since the last whole draw, at most every
   * `WAVE_DEPTH_CACHE_REFRESH_SECONDS`.
   *
   * @hot
   */
  protected tilesChanged(source: WaveDepthCacheSource, now: number): boolean {
    const { terrain, bathymetry = null } = source

    if (now - this.laidAtMilliseconds < WAVE_DEPTH_CACHE_REFRESH_SECONDS * 1000) return false

    return (
      (terrain !== null && terrain.visibleTilesVersion !== this.laidTilesVersion) ||
      (bathymetry !== null && bathymetry.terrain.visibleTilesVersion !== this.laidBathymetryVersion)
    )
  }

  /**
   * Keeps where the square is laid (its south-west corner at `west`, `south`, texels of the plane) and what it is
   * drawn for, and sets the uniforms the samplers read.
   *
   * @hot
   */
  protected lay(source: WaveDepthCacheSource, west: number, south: number, halfSizeMeters: number): void {
    const { surface, texels } = this
    const texelMeters = (2 * halfSizeMeters) / texels

    this.laidWest = west
    this.laidSouth = south
    this.laidHalfSizeMeters = halfSizeMeters
    this.laidAnchorVersion = surface.anchorVersion
    this.laidSeaLevelMeters = surface.seaLevelMeters
    this.laidBathymetrySeaLevelMeters = source.bathymetry?.seaLevelMeters ?? 0
    this.laidExaggeration = source.terrain?.exaggeration ?? 1
    this.laidTerrain = source.terrain
    this.laidBathymetry = source.bathymetry ?? null
    this.laidTexelMeters = texelMeters
    this.centre.value.set(west * texelMeters + halfSizeMeters, south * texelMeters + halfSizeMeters)
    this.halfSizeMeters.value = halfSizeMeters
    this.originColumn.value = wrap(west, texels)
    this.originRow.value = wrap(south, texels)
  }

  /**
   * Draws the strips planned, the terrain's and the bathymetry's tiles, copies each into the wrapping textures, then runs
   * the shore pass. The bathymetry's strips only add to a square drawn `whole` before.
   *
   * @hot
   */
  protected drawStrips(renderer: WebGPURenderer, terrain: Terrain, source: WaveDepthCacheSource, whole: boolean): void {
    const texelMeters = this.laidTexelMeters
    let bathymetryDrawn = (source.bathymetry ?? null) !== null && (whole || this.bathymetryValid.value === 1)
    let drawn = true

    for (let index = 0; index < this.stripCount && drawn; index++) {
      const strip = this.strips[index]!

      this.layCamera(source.earth, strip, texelMeters)
      this.target.viewport.set(0, 0, strip.width, strip.height)
      drawn = terrain.renderTiles(renderer, this.camera, this.target, this.tilesDrawing)
      if (drawn) this.copyStrip(renderer, this.copyTiles, strip)

      if (drawn && bathymetryDrawn) {
        // Cleared to nothing drawn, elevation 0: filtered, the elevation blends weighted by whether drawn.
        bathymetryDrawn = source.bathymetry!.terrain.renderTiles(renderer, this.camera, this.target, this.bathymetryDrawing)
        if (bathymetryDrawn) this.copyStrip(renderer, this.copySeafloor, strip)
      }
    }

    this.target.viewport.set(0, 0, this.texels, this.texels)
    this.finishDraw(renderer, drawn, bathymetryDrawn)
  }

  /**
   * Runs the shore pass after the strips were `drawn`, and marks what is valid.
   *
   * @hot
   */
  protected finishDraw(renderer: WebGPURenderer, drawn: boolean, bathymetryDrawn: boolean): void {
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
      setStrip(strips[0]!, west, south, texels)
      strips[0]!.height = texels
      this.stripCount = 1

      return
    }

    const eastward = west - this.laidWest
    const northward = south - this.laidSouth
    let count = 0

    if (eastward !== 0) {
      setStrip(strips[count]!, eastward > 0 ? this.laidWest + texels : west, south, Math.abs(eastward))
      strips[count++]!.height = texels
    }

    if (northward !== 0) {
      setStrip(strips[count]!, Math.max(west, this.laidWest), northward > 0 ? this.laidSouth + texels : south, texels - Math.abs(eastward))
      strips[count++]!.height = Math.abs(northward)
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
    return wrappedUv(this, this.texels, plane)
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

    // Levels come weighted by whether they are known: divided back, or beside unknown texels a lake far above the sea (or
    // water far below it) would slide towards sea level. Sea level where none is known.
    const level = texel.y.div(max(texel.z, 1e-2))

    return {
      water: float(1).add(texel.x.sub(1).mul(trusted)) as unknown as Node<'float'>,
      surfaceMeters: seaLevelOverPlaneMeters.add(level.mul(trusted)) as unknown as Node<'float'>,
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

/** Lays a strip's south-west corner and width; its height is set beside. */
const setStrip = (strip: WaveDepthCacheStrip, west: number, south: number, width: number): void => {
  strip.west = west
  strip.south = south
  strip.width = width
}

/** `value` modulo `size`, from 0 to `size` - 1 for negative values too. */
const wrap = (value: number, size: number): number => {
  return ((value % size) + size) % size
}

const CLEAR_COLOR = new Color(1, 0, 0)
const BATHYMETRY_CLEAR_COLOR = new Color(0, 0, 0)
const scratchMatrix = new Matrix4()
