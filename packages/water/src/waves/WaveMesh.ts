import { compileInBackground, enableBackgroundCompilation } from '@earthkit/globe/rendering'
import { type Terrain } from '@earthkit/globe'
import { endDiscardedFragments } from '@earthkit/globe/nodes'
import { Box3, type BufferGeometry, DoubleSide, Frustum, Matrix4, Mesh, Vector2, type Camera, type GeometryGroup } from 'three'
import { abs, float, frontFacing, max, select, smoothstep, transformNormalToView, uniform, varying, vec3, vec4 } from 'three/tsl'
import { MeshPhysicalNodeMaterial, type Node, type WebGPURenderer } from 'three/webgpu'

import { sampleSurfaceNode, vertexStageNodes, type WaveMeshStages, type WaveMeshSurfaceSample, type WaveMeshVertexNodes } from './waveMeshVertex.js'
import { groundAtNode, type WaveMeshGroundNodes, type WaveMeshPointGround } from './waveMeshGround.js'
import { blockBox, boxInFrustum, createRings, lookAhead, shallowsWeightAt, type BlockCullBounds, type WaveMeshBlock } from './waveMeshGeometry.js'
import {
  WAVE_MESH_RESOLUTION,
  WAVE_MESH_LEVELS,
  WAVE_MESH_MINIMUM_CELL_METERS,
  WAVE_MESH_MAXIMUM_CAMERA_HEIGHT_METERS,
  WAVE_MESH_SHALLOWS_FADE_SECONDS,
  WATER_INDEX_OF_REFRACTION,
  WAVE_MESH_INTERACTION_BUBBLE_SHARE,
  checkResolution,
  checkSurf,
  directionTowards,
  type WaveMeshShading,
  type WaveMeshView,
  type WaveMeshGround,
  type WaveMeshGroundSource,
  type WaveMeshOptions,
} from './waveMeshDefinitions.js'
import {
  surfCourseNode,
  surfFoamNode,
  surfNode,
  surfSlopeNode,
  type WaveMeshSurfNodes,
  type WaveSurf,
  type WaveSurfCourse,
  type WaveSurfGround,
  type WaveSurfSlopeInputs,
} from './waveMeshSurf.js'
import { WaveDepthCache, type WaveShore } from './WaveDepthCache.js'
import { WaveSurfRefraction } from './WaveSurfRefraction.js'
import { deepWavenumber, SURF_BEACH_SLOPE } from './surf.js'
import type { WaveInteraction } from './WaveInteraction.js'
import type { WaveSurface } from './WaveSurface.js'
import type { WaveSurfaceNodes } from './waveSurfaceDefinitions.js'

/**
 * The sea's surface near the camera as geometry, moved by the waves: rings of cells around a point ahead of the camera,
 * each twice the size of the one inside it (geometry clipmaps), snapping to their own cells so the vertices never swim.
 * Only the blocks in view of the camera passed to `update` are drawn. Needs the GPU path (`WaveSurface.compute`):
 * without it, the mesh is hidden. See docs/spike/SPIKE.md, "WaveMesh: rings around the camera".
 * @example
 * import { Water } from '@earthkit/water'
 *
 * const water = new Water({ preset: 'open-ocean', waves: true, waveMesh: true })
 * earth.addPlugin(water)
 *
 * // `Water` owns the mesh and updates it each frame; its resolution follows the quality level.
 * const mesh = water.waveMesh
 * mesh.setResolution(96)
 */
export class WaveMesh {
  /** One material in an array, so the mesh draws only the groups `update` leaves (the blocks in view). */
  readonly mesh: Mesh<BufferGeometry, MeshPhysicalNodeMaterial[]>
  /** The mesh's material. */
  readonly material: MeshPhysicalNodeMaterial
  /** Cells from the centre to the edge of each ring (`setResolution` changes it). */
  get resolution(): number {
    return this.resolutionValue
  }

  protected resolutionValue: number
  /** `resolution` for the shaders, so a change needs no new ones. */
  protected readonly resolutionNode = uniform(WAVE_MESH_RESOLUTION)
  readonly levels: number
  /** The innermost ring's cell size, metres. */
  protected readonly cellSize = uniform(1)
  /**
   * Where the rings centre on the wave plane, metres east and north of its anchor: ahead of the camera along its view
   * (`WAVE_MESH_LOOK_AHEAD_SHARE`), so the detail lies where it looks. Each ring still snaps to its own cells.
   */
  readonly centre = uniform(new Vector2())
  /** 1 while drawn: the terrain's sea under it gives way (`coverage`). */
  readonly active = uniform(0)
  /**
   * How much of the shallows only the mesh knows it shows, 0 to 1: the seafloor from the bathymetry or the shore's slope,
   * and the surf. Fades in from 0 as the camera comes down from `WAVE_MESH_MAXIMUM_CAMERA_HEIGHT_METERS` to
   * `WAVE_MESH_SHALLOWS_FULL_HEIGHT_METERS`, eased over `WAVE_MESH_SHALLOWS_FADE_SECONDS`.
   */
  readonly shallowsWeight = uniform(0)
  /** When `shallowsWeight` was last eased, milliseconds (`performance.now`), or null while the mesh is hidden. */
  protected shallowsEasedAtMilliseconds: number | null = null
  protected readonly curvature = uniform(0)
  /** 1 when the terrain's elevation holds the seafloor's depth (`Water.depthFromElevation`): the shallows calm the waves. */
  readonly depthWeight = uniform(0)
  /** The sea state's significant wave height, metres: the shallows calm the waves below `WAVE_BREAKING_DEPTH_RATIO` of it. */
  readonly significantWaveHeightMeters = uniform(1)
  /**
   * The seafloor's slope from the shore where the terrain gives no depth (metres down per metre out, `Water.seafloorSlope`): the depth
   * the surf shoals over, and the seafloor shown through the shallows when `seafloorFromShore` is 1.
   */
  readonly seafloorSlope = uniform(SURF_BEACH_SLOPE)
  /** 1 to show the seafloor sloping from the shore where the terrain gives no depth (`Water.seafloorFromShore`), 0 not to. */
  readonly seafloorFromShore = uniform(1)
  /**
   * The surf's height in open water off the coast, metres (0: no surf). Near the shore it comes in from its direction,
   * refracts over the shallows (`refraction`), shortens and steepens and breaks at `WAVE_BREAKING_DEPTH_RATIO` of the depth.
   */
  readonly surfHeightMeters = uniform(0)
  /** The surf's deep-water wavenumber, rad/m: from its period (`setSurf`). */
  protected readonly surfDeepWavenumber = uniform(deepWavenumber(8))
  /** The surf's phase in time, `ω t` modulo a turn: its crests run towards the shore. */
  protected readonly surfTimePhase = uniform(0)
  protected surfAngularFrequency = (2 * Math.PI) / 8
  /** The way the surf runs offshore, radians from east towards north (`setSurf`'s direction, turned to where it goes). */
  protected surfDirectionRadians = directionTowards(270)
  /** The surf's phase refracted over the depth cache's map (the eikonal of the swell's phase), solved on the GPU. */
  readonly refraction: WaveSurfRefraction
  /** The ground under the mesh, drawn from above: where the water is, its level and depth. */
  readonly ground: WaveDepthCache
  /** What the ground's nodes read (`groundAt`). */
  protected readonly groundNodes: WaveMeshGroundNodes
  /** What the vertex stage and `sampleSurface` read, its override points (`groundAt`, `surfAt`) called through `this`. */
  protected readonly stages: WaveMeshStages
  /** What the surf's nodes read (`surfAt` and the others). */
  protected readonly surfNodes: WaveMeshSurfNodes
  protected readonly surface: WaveSurface
  /** The waves pressures make, added to the wind's, if any. */
  readonly interaction: WaveInteraction | null
  protected laidAnchorVersion = -1
  /** The camera's height over the water under it, metres, as of the last `update`. */
  protected cameraHeightAboveSurfaceMeters = Infinity
  /** The terrain's exaggeration at the last `update`: the levels it draws water at scale with it. */
  protected terrainExaggeration = 1
  /** The groups `cull` hands the geometry, reused every frame. */
  protected readonly groupPool: GeometryGroup[] = []

  constructor(
    surface: WaveSurface,
    shade: (waves: WaveSurfaceNodes, ground: WaveMeshGround, view: WaveMeshView) => WaveMeshShading,
    { resolution = WAVE_MESH_RESOLUTION, levels = WAVE_MESH_LEVELS, interaction }: WaveMeshOptions = {},
  ) {
    checkResolution(resolution)
    this.interaction = interaction ?? null
    if (!Number.isInteger(levels) || levels < 1 || levels > 16) throw new Error(`WaveMesh: levels must be a whole number from 1 to 16, got ${levels}.`)

    this.surface = surface
    this.resolutionValue = resolution
    this.resolutionNode.value = resolution
    this.levels = levels
    // The outer ring: `2 resolution` of its cells across.
    this.ground = new WaveDepthCache(surface, 2 * resolution)
    this.groundNodes = {
      curvature: this.curvature,
      depthWeight: this.depthWeight,
      seafloorSlope: this.seafloorSlope,
      seafloorFromShore: this.seafloorFromShore,
      shallowsWeight: this.shallowsWeight,
      significantWaveHeightMeters: this.significantWaveHeightMeters,
      ground: this.ground,
      surface,
    }
    this.refraction = new WaveSurfRefraction(this.ground, surface, plane => {
      const ground = this.groundAt(plane)

      return { depthMeters: ground.shallowMeters, water: ground.water }
    })
    this.surfNodes = {
      surfDeepWavenumber: this.surfDeepWavenumber,
      surfTimePhase: this.surfTimePhase,
      surfHeightMeters: this.surfHeightMeters,
      seafloorSlope: this.seafloorSlope,
      refraction: this.refraction,
      ground: this.ground,
    }
    this.stages = {
      resolutionNode: this.resolutionNode,
      cellSize: this.cellSize,
      centre: this.centre,
      curvature: this.curvature,
      active: this.active,
      shallowsWeight: this.shallowsWeight,
      levels,
      surface,
      groundAt: plane => this.groundAt(plane),
      surfAt: (plane, ground, spacingMeters, fade) => this.surfAt(plane, ground, spacingMeters, fade),
      surfSlope: surf => this.surfSlope(surf),
      interactionAt: (plane, spacingMeters) => this.interactionAt(plane, spacingMeters),
    }

    this.material = this.createMaterial(shade)
    this.mesh = new Mesh(createRings(resolution, levels), [this.material])
    this.mesh.name = 'WaveMesh'
    // The vertices move on the GPU: the bounds on the CPU do not hold them. `update` culls its blocks instead.
    this.mesh.frustumCulled = false
    // Before the terrain, whose seafloor and sea the depth test then skips under it.
    this.mesh.renderOrder = -1
    this.mesh.matrixAutoUpdate = false
    this.mesh.visible = false
  }

  /** The mesh's material, its nodes built (`buildNodes`), compiling in the background. */
  protected createMaterial(shade: (waves: WaveSurfaceNodes, ground: WaveMeshGround, view: WaveMeshView) => WaveMeshShading): MeshPhysicalNodeMaterial {
    // Water's index of refraction: 2 % reflected head-on (Fresnel), all of it at grazing angles.
    const material = new MeshPhysicalNodeMaterial({ metalness: 0, ior: WATER_INDEX_OF_REFRACTION })

    material.name = 'WaveMesh'
    this.buildNodes(material, shade)
    // Its shader is large: it compiles in the background, the terrain's sea drawn meanwhile (`active` stays 0 until then,
    // so the terrain does not give way). Only before its first draw: a later change compiles at once, as the mesh shows.
    compileInBackground(material, {
      onlyBeforeFirstDraw: true,
      onReady: () => {
        this.materialReady = true
        this.surface.compilationHooks.onReady?.()
      },
    })

    return material
  }

  /**
   * Whether the last `update` found the camera close enough for the mesh, waves on: it then shows on the GPU path. On
   * WebGL2 (no mesh) it says when the close sea is in view, what `adaptiveQuality` judges.
   */
  cameraNearSurface = false

  /** Whether the material's pipeline compiled (in the background): `active` stays 0 until then. */
  protected materialReady = false

  /**
   * Lays the mesh under the camera and shows it while it can: on the GPU path, below
   * `WAVE_MESH_MAXIMUM_CAMERA_HEIGHT_METERS` over the water (or the ground) under the camera, and when `visible` (waves
   * on, the globe rather than the flat map). With `source`, it draws the ground under it again when it moved, and with
   * its `camera` draws only the blocks that can be in that camera's view (hidden when none can).
   */
  update(visible: boolean, source?: WaveMeshGroundSource): void {
    const { surface } = this
    const height = this.cameraHeightAboveSurface(source?.terrain ?? null)

    this.cameraHeightAboveSurfaceMeters = height
    this.cameraNearSurface = visible && height < WAVE_MESH_MAXIMUM_CAMERA_HEIGHT_METERS
    this.terrainExaggeration = source?.terrain?.exaggeration ?? 1
    const shown = this.cameraNearSurface && surface.compute !== null

    this.mesh.visible = shown
    this.activate(shown, source?.renderer)
    this.easeShallows(shown, height)
    if (!shown) return

    this.layRings(height)
    if (source?.camera === undefined) this.drawAll()
    else this.mesh.visible = this.cull(source.camera)

    if (source !== undefined) this.updateGround(source)
  }

  /** Hides the mesh for a frame with no water in view, keeping all else: seen again, the sea is as it was. @hot */
  rest(): void {
    this.mesh.visible = false
  }

  /**
   * Sets `active` while `shown`, once the material's pipeline and the depth cache's kernels compiled.
   *
   * @hot
   */
  protected activate(shown: boolean, renderer: WebGPURenderer | undefined): void {
    // Drawn (to start its compile) but fully discarded until its pipeline is ready: the terrain's sea stands in. A renderer
    // that compiles nothing in the background (not initialised, a stand-in) compiles it at the first draw, as before.
    const compiling = !this.materialReady && renderer !== undefined && enableBackgroundCompilation(renderer)

    // And not before the depth cache's kernels: the mesh would show without its shores, surf or shallows.
    this.active.value = shown && !compiling && (renderer === undefined || this.ground.compiled(renderer)) ? 1 : 0
  }

  /**
   * Lays the rings for a camera `heightMeters` over the water: their cells, their centre ahead of it, the plane's frame.
   *
   * @hot
   */
  protected layRings(heightMeters: number): void {
    const { surface } = this

    this.surfTimePhase.value = (this.surfAngularFrequency * surface.timeSeconds) % (2 * Math.PI)
    // Finer near the sea (the innermost ring reaches about half the height), a power of two so the rings keep their places.
    this.cellSize.value = 2 ** Math.min(0, Math.max(Math.log2(WAVE_MESH_MINIMUM_CELL_METERS), Math.floor(Math.log2(heightMeters / (2 * this.resolution)))))
    lookAhead(surface.cameraPlane.value, surface.cameraForward, heightMeters, this.centre.value)
    if (this.laidAnchorVersion !== surface.anchorVersion) {
      this.mesh.matrix.copy(surface.planeFrame)
      this.mesh.matrixWorldNeedsUpdate = true
      this.curvature.value = 1 / (2 * surface.curvatureRadiusMeters)
      this.laidAnchorVersion = surface.anchorVersion
    }
  }

  /**
   * Draws the ground under the outer ring again when it moved, and solves the surf's refraction over it.
   *
   * @hot
   */
  protected updateGround(source: WaveMeshGroundSource): void {
    // Over the outer ring, which snaps to twice its cells.
    const outer = this.cellSize.value * 2 ** (this.levels - 1)
    const centre = this.centre.value

    scratchCentre.set(Math.floor(centre.x / (2 * outer)) * 2 * outer, Math.floor(centre.y / (2 * outer)) * 2 * outer)
    this.ground.update(source, scratchCentre, this.resolution * outer)
    // Solved only while there is surf to draw: after each redraw of the map, over a few frames.
    if (source.renderer !== undefined && this.surfHeightMeters.value > 0) {
      this.refraction.update(source.renderer, this.surfDeepWavenumber.value, this.surfDirectionRadians)
    }
  }

  /**
   * Eases `shallowsWeight` towards what the camera's height asks for (`WAVE_MESH_SHALLOWS_FULL_HEIGHT_METERS`), over
   * `WAVE_MESH_SHALLOWS_FADE_SECONDS`: the mesh appearing, a zoom across its height or a jump down all fade them in.
   * Back to 0 while hidden, so the next showing fades in again.
   */
  protected easeShallows(shown: boolean, heightMeters: number): void {
    if (!shown) {
      this.shallowsWeight.value = 0
      this.shallowsEasedAtMilliseconds = null

      return
    }

    const now = performance.now()
    const elapsedSeconds = this.shallowsEasedAtMilliseconds === null ? 0 : Math.min((now - this.shallowsEasedAtMilliseconds) / 1000, 0.25)

    this.shallowsEasedAtMilliseconds = now
    const target = shallowsWeightAt(heightMeters)
    const kept = Math.exp(-elapsedSeconds / WAVE_MESH_SHALLOWS_FADE_SECONDS)
    const eased = target + (this.shallowsWeight.value - target) * kept

    // Settled once within a thousandth, so a still camera reaches exactly what its height asks for.
    this.shallowsWeight.value = Math.abs(eased - target) < 1e-3 ? target : eased
  }

  /** Draws every block: one group over the whole index buffer. */
  protected drawAll(): void {
    const index = this.mesh.geometry.getIndex()

    this.setGroups(0)
    if (index !== null) this.setGroup(0, 0, index.count)
  }

  /**
   * Leaves the geometry a group for each run of blocks that can be in `camera`'s view (adjacent blocks merged, as they lie
   * one after the other in the index buffer); false when none can. Each block's bounds hold what the vertex shader can make
   * of it: its cells as its ring snaps them, widened by the waves' and the surf's pull and a cell or two for the GPU's
   * rounding (morphing moves vertices only within the block), from below the water's lowest level to above its highest.
   */
  protected cull(camera: Camera): boolean {
    const { surface } = this

    scratchViewProjection.multiplyMatrices(camera.projectionMatrix, scratchMatrix.copy(camera.matrixWorld).invert())
    scratchFrustum.setFromProjectionMatrix(scratchViewProjection, camera.coordinateSystem, (camera as { reversedDepth?: boolean }).reversedDepth ?? false)
    // The plane's frame in the world: the mesh lies on the earth, its matrix the plane's frame in ECEF.
    scratchMatrix.copy(this.mesh.matrix)
    if (this.mesh.parent !== null) scratchMatrix.premultiply(this.mesh.parent.matrixWorld)

    const waveHeight = this.significantWaveHeightMeters.value
    const surfHeight = this.surfHeightMeters.value
    const horizontalMargin = CULL_WAVE_HEIGHTS * waveHeight * Math.max(surface.choppiness.value, 1) + CULL_WAVE_HEIGHTS * surfHeight
    const verticalMargin = CULL_WAVE_HEIGHTS * (waveHeight + surfHeight)
    // The water under the camera, over sea level, and the lowest water on land (the Dead Sea) as the terrain draws it.
    const underCamera = surface.cameraHeightAboveSeaMeters - this.cameraHeightAboveSurfaceMeters
    const lowestLevel = Math.min(0, Number.isFinite(underCamera) ? underCamera : 0, LOWEST_WATER_LEVEL_METERS * this.terrainExaggeration)
    // Water seen from above lies below the camera (higher, the terrain would hide its underside), the more so the farther
    // as it bends away, so the camera's height bounds every level that can show.
    const highestLevel = Math.max(0, Number.isFinite(underCamera) ? underCamera : 0, surface.cameraPlaneHeight.value)

    cullBounds.cellMeters = this.cellSize.value
    cullBounds.centre = this.centre.value
    cullBounds.horizontalMargin = horizontalMargin
    cullBounds.verticalMargin = verticalMargin
    cullBounds.curvature = this.curvature.value
    cullBounds.lowestLevel = lowestLevel
    cullBounds.highestLevel = highestLevel
    let groups = 0
    let runStart = 0
    let runEnd = -1
    const blocks = this.blocks()

    for (let index = 0; index < blocks.length; index++) {
      const block = blocks[index]!

      if (!boxInFrustum(blockBox(block, cullBounds, scratchBox), scratchMatrix, scratchFrustum)) continue

      if (block.start === runEnd) {
        runEnd += block.count
        continue
      }

      if (runEnd >= 0) this.setGroup(groups++, runStart, runEnd - runStart)

      runStart = block.start
      runEnd = block.start + block.count
    }

    if (runEnd >= 0) this.setGroup(groups++, runStart, runEnd - runStart)

    this.setGroups(groups)

    return groups > 0
  }

  /** The blocks of the rings, from their geometry (`createRings`). */
  protected blocks(): readonly WaveMeshBlock[] {
    return (this.mesh.geometry.userData.blocks as WaveMeshBlock[] | undefined) ?? []
  }

  /** Sets the geometry's group `index` from the pool (the geometry keeps `setGroups` of them). */
  protected setGroup(index: number, start: number, count: number): void {
    const group = (this.groupPool[index] ??= { start: 0, count: 0, materialIndex: 0 })

    group.start = start
    group.count = count
    this.mesh.geometry.groups[index] = group
  }

  /** Keeps the geometry's first `count` groups. */
  protected setGroups(count: number): void {
    this.mesh.geometry.groups.length = count
  }

  /**
   * Lays the rings again with `resolution` cells from the centre to each ring's edge: a quality change at runtime. The
   * shaders stay as they are; the ground map keeps its texels over the new rings.
   */
  setResolution(resolution: number): void {
    checkResolution(resolution)
    if (resolution === this.resolutionValue) return

    this.resolutionValue = resolution
    this.resolutionNode.value = resolution
    this.mesh.geometry.dispose()
    this.mesh.geometry = createRings(resolution, this.levels)
  }

  /**
   * The surf near the shore: its height in open water (0: none), metres, its period, seconds, and the direction it comes
   * from, degrees clockwise from north (as the wind's: 270 from the west).
   */
  setSurf(heightMeters: number, periodSeconds: number, directionDegrees = 270): void {
    checkSurf(heightMeters, periodSeconds, directionDegrees)
    this.surfHeightMeters.value = heightMeters
    this.surfDeepWavenumber.value = deepWavenumber(periodSeconds)
    this.surfAngularFrequency = (2 * Math.PI) / periodSeconds
    this.surfDirectionRadians = directionTowards(directionDegrees)
  }

  /**
   * The camera's height over what it looks down on: sea level, or the terrain as drawn under it where a tile covers it
   * and it lies higher (a sea on the geoid above the ellipsoid). Below sea level the camera is over a depression (the
   * Dead Sea): the drawn ground then, as a seafloor the terrain draws under its water can only lie below a camera above
   * sea level.
   */
  protected cameraHeightAboveSurface(terrain: Terrain | null): number {
    const { surface } = this
    const ground = terrain?.sampleElevation(surface.cameraLongitudeRadians, surface.cameraLatitudeRadians) ?? null

    if (ground === null) return surface.cameraHeightAboveSeaMeters

    const seaLevel = surface.cameraHeightMeters - surface.cameraHeightAboveSeaMeters

    return surface.cameraHeightMeters - (surface.cameraHeightAboveSeaMeters < 0 ? ground : Math.max(ground, seaLevel))
  }

  /**
   * 1 where the mesh draws the sea, at a point of the wave plane: inside the outer ring, `insetCells` of its cells short
   * of its edge. The mesh discards its fragments beyond 3; the terrain's sea gives way within 4, so the two overlap by a
   * cell (where the outer ring lies flat) and no gap opens between them.
   */
  coverage(plane: Node<'vec2'>, insetCells = 3): Node<'float'> {
    const reach = this.cellSize.mul(2 ** (this.levels - 1)).mul(this.resolutionNode.sub(insetCells))
    const offset = abs(plane.sub(this.centre))

    return float(1)
      .sub(smoothstep(reach, reach.add(1e-3), max(offset.x, offset.y)))
      .mul(this.active) as unknown as Node<'float'>
  }

  /**
   * The surface as the mesh draws it at a point of the plane (before the waves move it), outside the mesh's own shaders:
   * the ring that draws there, its vertices' spacing and fades, so what a probe reads is what is on screen. Zero while
   * the mesh is hidden (the terrain's sea is flat). `displacement` is east, north and up, metres; `slope` east and north;
   * `heightAboveSeaMeters` the surface's height over sea level at the point (a lake's level included); `water` 1 over water.
   */
  sampleSurface(plane: Node<'vec2'>): WaveMeshSurfaceSample {
    return sampleSurfaceNode(this.stages, plane)
  }

  /**
   * The ground at a point of the plane: the water's level over the plane (sea level, the Earth's curvature applied, where
   * the cache knows nothing), whether it is water, its depth, and how much the waves keep there: each cascade shaped by
   * the depth (`depthWeights`: the long waves feel the bottom first, `WaveSurface.depthWeights`), then all calmed where
   * the sea they make would break in the shallows (when the depth is known), and flat over the last metres of the shore.
   * `waveDepthMeters` is the depth they take (`WAVE_UNKNOWN_DEPTH_METERS` where it is not known).
   */
  protected groundAt(plane: Node<'vec2'>): WaveMeshPointGround {
    return groundAtNode(this.groundNodes, plane)
  }

  /**
   * Where the surf's crests lie and which way they run at a point of the plane (`phase + ω t` a whole number of turns at a
   * crest), and how much of it reaches there: refracted from offshore once solved, else running straight at the nearest
   * shore. See docs/spike/SPIKE.md, "WaveMesh: the surf".
   */
  protected surfCourse(plane: Node<'vec2'>, shore: WaveShore): WaveSurfCourse {
    return surfCourseNode(this.surfNodes, plane, shore)
  }

  /**
   * The surf at a point of the plane: coming in along `surfCourse`, shoaling over the shallows and breaking at
   * `WAVE_BREAKING_DEPTH_RATIO` of the depth; faded where the vertices lie too far apart (`spacingMeters`) and by `fade`.
   */
  protected surfAt(plane: Node<'vec2'>, ground: WaveSurfGround, spacingMeters: Node<'float'>, fade: Node<'float'>): WaveSurf {
    return surfNode(this.surfNodes, plane, ground, { spacingMeters, fade, course: this.surfCourse(plane, ground.shore) })
  }

  /**
   * The surf's slope: `A k sin φ` towards the shore, over how much the crests gather (`1 − Q A k cos φ`), so the crests
   * are sharp and the troughs broad.
   */
  protected surfSlope(surf: WaveSurfSlopeInputs): Node<'vec2'> {
    return surfSlopeNode(this.surfNodes, surf)
  }

  /**
   * The surf zone's foam density, 0 to 1: thick on the breaking crests' front, left behind them as they run on (the bore's
   * whitewater), over a lasting sheen of foam where the surf breaks. Broken into patches by the caller.
   */
  protected surfFoam(phase: Node<'float'>, breaking: Node<'float'>, resolved: Node<'float'>): Node<'float'> {
    return surfFoamNode(this.surfNodes, phase, breaking, resolved)
  }

  /** The vertex stage: the rings snapped to the camera, morphed between levels, and moved by the waves; sets `positionNode`. */
  protected buildVertexNodes(material: MeshPhysicalNodeMaterial): WaveMeshVertexNodes {
    return vertexStageNodes(this.stages, material)
  }

  protected buildNodes(
    material: MeshPhysicalNodeMaterial,
    shade: (waves: WaveSurfaceNodes, ground: WaveMeshGround, view: WaveMeshView) => WaveMeshShading,
  ): void {
    const { surface } = this
    const { plane, moved, ground, shallows, surf, displacement } = this.buildVertexNodes(material)

    // Fragments: the waves sampled per pixel where this point of the plane lay before it moved.
    const fragmentPlane = varying(plane, 'wavePlane') as unknown as Node<'vec2'>
    const drawnPlane = varying(moved, 'waveDrawnPlane') as unknown as Node<'vec2'>
    // The seafloor's depth, and how much it is known: the shore's slope fades out with the outer ring's waves, where the
    // terrain's sea (which knows no shore) takes over; the terrain's own depth, which that sea shows too, stays.
    const depthMeters = varying(ground.seafloor.depthMeters, 'waveDepth') as unknown as Node<'float'>
    const seafloorWeight = varying(
      max(ground.seafloor.elevationWeight, ground.seafloor.shoreWeight.mul(shallows)),
      'waveSeafloorWeight',
    ) as unknown as Node<'float'>
    const waveHeightMeters = varying(displacement.z, 'waveHeight') as unknown as Node<'float'>
    const waterLevel = varying(ground.surfaceMeters, 'waveLevel') as unknown as Node<'float'>
    // The surf: its height, wavenumber, lean and breaking vary slowly, from the vertices; its phase and way to the shore
    // from the shore map per pixel, as the vertices' phase, interpolated across a triangle, would bend the crests into
    // a sawtooth where the vertices lie a few to a wave.
    const surfShape = varying(vec4(surf.amplitudeMeters, surf.wavenumber, surf.lean, surf.breaking), 'waveSurfShape') as unknown as Node<'vec4'>
    const surfResolved = varying(surf.resolved, 'waveSurfResolved') as unknown as Node<'float'>
    const fragmentCourse = this.surfCourse(fragmentPlane, this.ground.sampleShore(fragmentPlane))
    const surfPhase = fragmentCourse.phase
    const surfTowards = fragmentCourse.towards
    // The depth the waves take, so the fragments' slopes flatten with the vertices over the shallows.
    const waveDepthMeters = varying(ground.waveDepthMeters, 'waveShapingDepth') as unknown as Node<'float'>
    const sea = surface.sampleWaves(fragmentPlane, undefined, waveDepthMeters)
    // The interactive waves' slopes and foam: their foam broken into patches with the surf's, in one pattern.
    const wake = this.interactionAt(fragmentPlane)
    const surfFoam = this.surfFoam(surfPhase, surfShape.w as unknown as Node<'float'>, surfResolved)
    const waves: WaveSurfaceNodes = {
      ...sea,
      slope: sea.slope
        .add(
          this.surfSlope({
            towardsShore: surfTowards,
            phase: surfPhase,
            amplitudeMeters: surfShape.x as unknown as Node<'float'>,
            wavenumber: max(surfShape.y, 1e-4) as unknown as Node<'float'>,
            lean: surfShape.z as unknown as Node<'float'>,
          }),
        )
        .add(wake.yz) as unknown as Node<'vec2'>,
      foam: max(sea.foam, surface.patternFoam(fragmentPlane, max(surfFoam, wake.w) as unknown as Node<'float'>)) as unknown as Node<'float'>,
      bubbles: max(sea.bubbles ?? float(0), wake.w.mul(WAVE_MESH_INTERACTION_BUBBLE_SHARE)) as unknown as Node<'float'>,
    }
    // The slopes tilt the plane's up (the mesh's z), in its own frame: east is x, north y.
    const normal = vec3(waves.slope.x.negate(), waves.slope.y.negate(), 1).normalize() as unknown as Node<'vec3'>
    const toCamera = vec3(
      surface.cameraPlane.sub(drawnPlane),
      surface.cameraPlaneHeight.sub(waterLevel.add(waveHeightMeters)),
    ).normalize() as unknown as Node<'vec3'>
    const { color, roughness, emissive, underside } = shade(
      waves,
      { depthMeters, seafloorWeight, surfZone: surfShape.w as unknown as Node<'float'> },
      { normal, toCamera, waveHeightMeters, significantWaveHeightMeters: this.significantWaveHeightMeters as unknown as Node<'float'> },
    )

    // Both sides: a crest higher than the camera shows its underside, which would otherwise leave a hole to the sky's black.
    material.side = DoubleSide
    material.colorNode = select(frontFacing, color, vec3(0)) as unknown as Node<'vec3'>
    material.roughnessNode = select(frontFacing, roughness, float(1)) as unknown as Node<'float'>
    material.emissiveNode = select(frontFacing, emissive ?? vec3(0), underside ?? vec3(0)) as unknown as Node<'vec3'>
    // Seen from below, the surface faces down.
    material.normalNode = transformNormalToView(select(frontFacing, normal, normal.negate()) as unknown as Node<'vec3'>)
    // Over water only, where the waves moved it (the terrain gives way by the same map), up to its edge (`coverage`).
    material.maskNode = endDiscardedFragments(this.coverage(drawnPlane).greaterThan(0.5).and(this.coversWater(drawnPlane)) as unknown as Node<'bool'>)
  }

  /** The interactive waves at a point of the plane (height, slope east and north, foam), or none without them. */
  protected interactionAt(plane: Node<'vec2'>, spacingMeters?: Node<'float'>): Node<'vec4'> {
    return (this.interaction?.sample(plane, spacingMeters) ?? vec4(0)) as unknown as Node<'vec4'>
  }

  /** Whether the terrain draws water at a point of the plane, by the ground map: the mesh draws there, the terrain gives way. */
  coversWater(plane: Node<'vec2'>): Node<'bool'> {
    return this.ground.sample(plane, float(0) as unknown as Node<'float'>).water.greaterThanEqual(0.5) as unknown as Node<'bool'>
  }

  dispose(): void {
    this.refraction.dispose()
    this.ground.dispose()
    this.mesh.geometry.dispose()
    this.material.dispose()
  }
}

/**
 * How far the waves and the surf can move a vertex, in significant wave heights (and surf heights): the highest crests
 * reach about 1.25 of it, sideways by the choppiness as much, the surf's about one, and a swell shoaling over the
 * shallows grows by up to about 1.6 before it breaks.
 */
const CULL_WAVE_HEIGHTS = 3.2
/** The lowest water level on land, metres above sea level: the Dead Sea's, and falling. */
const LOWEST_WATER_LEVEL_METERS = -440

const scratchCentre = new Vector2()
const scratchMatrix = new Matrix4()
const scratchViewProjection = new Matrix4()
const scratchFrustum = new Frustum()
const scratchBox = new Box3()
const cullBounds: BlockCullBounds = {
  cellMeters: 1,
  centre: new Vector2(),
  horizontalMargin: 0,
  verticalMargin: 0,
  curvature: 0,
  lowestLevel: 0,
  highestLevel: 0,
}
