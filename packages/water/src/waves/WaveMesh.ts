import { compileInBackground, enableBackgroundCompilation } from '@earthkit/globe/rendering'
import { type Terrain } from '@earthkit/globe'
import { BufferAttribute, BufferGeometry, DoubleSide, Frustum, Matrix4, Mesh, Vector2, Vector3, type Camera, type GeometryGroup, type Object3D } from 'three'
import {
  abs,
  ceil,
  clamp,
  cos,
  exp,
  exp2,
  float,
  floor,
  fract,
  frontFacing,
  log2,
  max,
  min,
  mix,
  positionGeometry,
  select,
  sin,
  smoothstep,
  transformNormalToView,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { MeshPhysicalNodeMaterial, type Node, type WebGPURenderer } from 'three/webgpu'

import { breakingFactorNode, WAVE_BREAKING_DEPTH_RATIO, WAVE_UNKNOWN_DEPTH_METERS } from './depth.js'
import type { WaveBathymetry } from './WaveBathymetry.js'
import { WaveDepthCache, type WaveGround, type WaveShore } from './WaveDepthCache.js'
import { WaveSurfRefraction } from './WaveSurfRefraction.js'
import { deepWavenumber, SURF_BEACH_SLOPE, shallowWavenumberNode, shoalingCoefficientNode, surfPhaseNode } from './surf.js'
import type { WaveInteraction } from './WaveInteraction.js'
import type { WaveSurface, WaveSurfaceNodes } from './WaveSurface.js'

/** Cells from the centre to the edge of each ring of the mesh (a ring is twice this across). */
export const WAVE_MESH_RESOLUTION = 48
/** Rings of the mesh, each twice the cell size of the one inside it. */
export const WAVE_MESH_LEVELS = 10
/** The finest cell the mesh lays, metres: right at the water, the short chop becomes geometry. */
export const WAVE_MESH_MINIMUM_CELL_METERS = 2 ** -6
/**
 * How far ahead of the camera the rings centre, as a share of where the view's centre meets the sea: the fine rings
 * then lie in view rather than under and behind the camera.
 */
export const WAVE_MESH_LOOK_AHEAD_SHARE = 0.5
/** The farthest the rings centre ahead of the camera, in camera heights: the sea at the bottom of the view stays fine. */
export const WAVE_MESH_LOOK_AHEAD_HEIGHTS = 4
/**
 * Above this height over the sea the mesh is not drawn, metres: its displacement no longer shows, and the terrain's
 * waves (normals only) are enough.
 */
export const WAVE_MESH_MAXIMUM_CAMERA_HEIGHT_METERS = 1500
/**
 * Below this height over the sea the mesh's shallows (the seafloor and surf it alone knows) show in full, metres: from
 * here up to `WAVE_MESH_MAXIMUM_CAMERA_HEIGHT_METERS` they fade out, so the terrain's sea, which knows neither, takes
 * over with no step.
 */
export const WAVE_MESH_SHALLOWS_FULL_HEIGHT_METERS = 1000
/** How quickly the mesh's shallows follow the camera's height, seconds (exponential): a jump in height still eases. */
export const WAVE_MESH_SHALLOWS_FADE_SECONDS = 0.4

/** What the sea looks like on the mesh, from the waves at the fragment: the plugin's own shading. */
export interface WaveMeshShading {
  color: Node<'vec3'>
  roughness: Node<'float'>
  /** Light the water sends out of itself (the sun's light scattered through the crests), radiance. */
  emissive?: Node<'vec3'>
  /**
   * The surface seen from below, radiance: when a crest rises over the camera, it sees the waves' underside. Without it,
   * the underside is dark.
   */
  underside?: Node<'vec3'>
}

/** The geometry at a fragment of the mesh, in the wave plane's frame (x east, y north, z up), for its shading. */
export interface WaveMeshView {
  /** The surface's normal, unit. */
  normal: Node<'vec3'>
  /** Towards the camera, unit. */
  toCamera: Node<'vec3'>
  /** How high the waves lift the surface here over the water's level, metres (negative in a trough). */
  waveHeightMeters: Node<'float'>
  /** The sea state's significant wave height, metres: what a crest's height compares with. */
  significantWaveHeightMeters: Node<'float'>
}

/** The ground under a fragment of the mesh, for its shading. */
export interface WaveMeshGround {
  /**
   * How far the seafloor lies below the water, metres: from the terrain's elevation where it holds the depth, else from
   * the nearest shore down the seafloor's slope (`seafloorSlope`); very deep where neither is known.
   */
  depthMeters: Node<'float'>
  /** How much `depthMeters` is known, 0 to 1: the seafloor shows through the water only as much. */
  seafloorWeight: Node<'float'>
  /** 1 in the surf zone, where the surf breaks (0 elsewhere): the water there is churned and clouded with sand. */
  surfZone: Node<'float'>
}

/** The seafloor shown through the mesh at a point, and how much each of its sources knows of it. */
interface WaveSeafloor {
  /** Below the water, metres: the terrain's depth where known, else the slope from the shore. */
  depthMeters: Node<'float'>
  /** How much the terrain's elevation gives the depth, 0 to 1: the terrain's sea beyond the mesh shows it too. */
  elevationWeight: Node<'float'>
  /** How much the bathymetry or the slope from the shore give it, 0 to 1: the mesh alone shows them. */
  shoreWeight: Node<'float'>
}

/** What the mesh needs of the earth to read the ground under it: without it, it lies at sea level over everything. */
export interface WaveMeshGroundSource {
  renderer: WebGPURenderer | undefined
  terrain: Terrain | null
  /** The object whose frame is ECEF. */
  earth: Object3D
  /** The seafloor's depth from elevation tiles (`Water.bathymetry`), or null for none. */
  bathymetry?: WaveBathymetry | null
  /**
   * The camera the mesh is drawn for: only its blocks that can be in this camera's view are drawn. Without it, the
   * whole mesh is drawn.
   */
  camera?: Camera
}

/**
 * A block of the mesh's index buffer (`createRings` stores them in `geometry.userData.blocks`): `count` indices from
 * `start`, the triangles of one ring's cells from `minimumX` to `maximumX` and `minimumY` to `maximumY`, in that ring's
 * cell coordinates (its vertices' positions).
 */
export interface WaveMeshBlock {
  level: number
  start: number
  count: number
  minimumX: number
  maximumX: number
  minimumY: number
  maximumY: number
}

/** Seawater's index of refraction for visible light. */
export const WATER_INDEX_OF_REFRACTION = 1.34

export { WAVE_BREAKING_DEPTH_RATIO } from './depth.js'

/**
 * The surf at a point of the plane, from the vertex to its fragments: the way to the shore, the phase from it (without
 * time), its height, wavenumber, lean and how much it breaks.
 */
interface WaveSurf {
  displacement: Node<'vec3'>
  towardsShore: Node<'vec2'>
  phase: Node<'float'>
  amplitudeMeters: Node<'float'>
  wavenumber: Node<'float'>
  /** Gerstner's `Q A k`: how far the crests lean and sharpen, 0 to below 1. */
  lean: Node<'float'>
  breaking: Node<'float'>
  /** 1 where the vertices resolve the waves, 0 where they lie too far apart and only the surf zone's mean shows. */
  resolved: Node<'float'>
}

/** How far a surf crest leans (Gerstner's `Q A k`) before it breaks, and once broken. */
const SURF_LEAN = 0.45
const SURF_BREAKING_LEAN = 0.85
/** The whitewater a breaking crest leaves behind: its density just behind the crest, and how fast it thins over a wave. */
const SURF_WHITEWATER_DENSITY = 0.75
const SURF_WHITEWATER_DECAY = 3
/** The foam lasting all over the surf zone, between the crests' whitewater. */
const SURF_ZONE_FOAM_DENSITY = 0.12
/** The surf zone's foam density averaged over a wave, where its waves are too fine to draw. */
const SURF_FOAM_MEAN_DENSITY = 0.25

/** The shape of the sea mesh: its rings and the wakes it shows. */
export interface WaveMeshOptions {
  /** Cells from the centre to the edge of each ring. Default: `WAVE_MESH_RESOLUTION`. */
  resolution?: number
  /** Rings. Default: `WAVE_MESH_LEVELS`. */
  levels?: number
  /** Waves that pressures make (boats' wakes), added to the wind's: their height, slopes and foam. Default: none. */
  interaction?: WaveInteraction
}

/** How much of the interactive waves' foam stands for bubbles under it (a wake's turquoise glow), 0 to 1. */
export const WAVE_MESH_INTERACTION_BUBBLE_SHARE = 0.7

/**
 * The sea's surface near the camera as geometry, moved by the waves: rings of cells around a point ahead of the camera
 * along its view (`lookAhead`, so the detail lies where it looks rather than under and behind it), each twice the
 * size of the one inside it (geometry clipmaps, Losasso & Hoppe 2004, as ocean renderers such as Crest lay them), so the
 * detail per pixel is about even from the camera's feet to the mesh's edge. Each ring snaps to its own cells as the
 * camera moves, so its vertices sample the waves at fixed places and never swim; the outer part of each ring morphs its
 * odd vertices onto the next ring's grid, so rings meet without cracks or pops. The innermost cell scales with the
 * camera's height (about a 96th of it, a power of two, from `WAVE_MESH_MINIMUM_CELL_METERS`, 1.6 cm, so right at the
 * water the short chop becomes geometry). Vertices move by the GPU's displacement (height and the choppy waves'
 * pull towards the crests); the fragments shade from the slopes, sampled per pixel. The outer ring flattens to the plane,
 * where the terrain's sea takes over (`coverage`), with the Earth's curvature applied, so the two meet seamlessly.
 *
 * Only the blocks of each ring (a 4 × 4 grid, `WaveMeshBlock`) that can be in the view of the camera passed to `update`
 * are drawn, as geometry groups of its one material: any other camera drawing the mesh (a reflection, a shadow) sees only
 * what that camera sees.
 *
 * Needs the GPU path (`WaveSurface.compute`): without it, nothing displaces and the mesh is hidden.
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
    this.refraction = new WaveSurfRefraction(this.ground, surface, plane => {
      const ground = this.groundAt(plane)

      return { depthMeters: ground.shallowMeters, water: ground.water }
    })
    // Water's index of refraction: 2 % reflected head-on (Fresnel), all of it at grazing angles.
    const material = new MeshPhysicalNodeMaterial({ metalness: 0, ior: WATER_INDEX_OF_REFRACTION })

    material.name = 'WaveMesh'
    this.buildNodes(material, shade)
    this.material = material
    // Its shader is large: it compiles in the background, the terrain's sea drawn meanwhile (`active` stays 0 until then,
    // so the terrain does not give way). Only before its first draw: a later change compiles at once, as the mesh shows.
    compileInBackground(material, {
      onlyBeforeFirstDraw: true,
      onReady: () => {
        this.materialReady = true
        this.surface.compilationHooks.onReady?.()
      },
    })
    this.mesh = new Mesh(createRings(resolution, levels), [material])
    this.mesh.name = 'WaveMesh'
    // The vertices move on the GPU: the bounds on the CPU do not hold them. `update` culls its blocks instead.
    this.mesh.frustumCulled = false
    this.mesh.matrixAutoUpdate = false
    this.mesh.visible = false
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
    // Drawn (to start its compile) but fully discarded until its pipeline is ready: the terrain's sea stands in. A renderer
    // that compiles nothing in the background (not initialised, a stand-in) compiles it at the first draw, as before.
    const renderer = source?.renderer
    const compiling = !this.materialReady && renderer !== undefined && enableBackgroundCompilation(renderer)

    // And not before the depth cache's kernels: the mesh would show without its shores, surf or shallows.
    this.active.value = shown && !compiling && (renderer === undefined || this.ground.compiled(renderer)) ? 1 : 0
    this.easeShallows(shown, height)
    if (!shown) return

    this.surfTimePhase.value = (this.surfAngularFrequency * surface.timeSeconds) % (2 * Math.PI)
    // Finer near the sea (the innermost ring reaches about half the height), a power of two so the rings keep their places.
    this.cellSize.value = 2 ** Math.min(0, Math.max(Math.log2(WAVE_MESH_MINIMUM_CELL_METERS), Math.floor(Math.log2(height / (2 * this.resolution)))))
    lookAhead(surface.cameraPlane.value, surface.cameraForward, height, this.centre.value)
    if (this.laidAnchorVersion !== surface.anchorVersion) {
      this.mesh.matrix.copy(surface.planeFrame)
      this.mesh.matrixWorldNeedsUpdate = true
      this.curvature.value = 1 / (2 * surface.curvatureRadiusMeters)
      this.laidAnchorVersion = surface.anchorVersion
    }

    if (source?.camera === undefined) this.drawAll()
    else this.mesh.visible = this.cull(source.camera)

    if (source !== undefined) {
      // Over the outer ring, which snaps to twice its cells.
      const outer = this.cellSize.value * 2 ** (this.levels - 1)
      const centre = this.centre.value

      scratchCentre.set(Math.floor(centre.x / (2 * outer)) * 2 * outer, Math.floor(centre.y / (2 * outer)) * 2 * outer)
      this.ground.update(source.renderer, source.terrain, source.earth, scratchCentre, this.resolution * outer, source.bathymetry ?? null)
      // Solved only while there is surf to draw: after each redraw of the map, over a few frames.
      if (source.renderer !== undefined && this.surfHeightMeters.value > 0) {
        this.refraction.update(source.renderer, this.surfDeepWavenumber.value, this.surfDirectionRadians)
      }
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
    const curvature = this.curvature.value
    const centre = this.centre.value
    let groups = 0
    let runStart = 0
    let runEnd = -1
    const blocks = this.blocks()

    for (let index = 0; index < blocks.length; index++) {
      const block = blocks[index]!
      const cell = this.cellSize.value * 2 ** block.level
      const margin = horizontalMargin + CULL_ROUNDING_CELLS * cell
      const centreX = Math.floor(centre.x / (2 * cell)) * 2 * cell
      const centreY = Math.floor(centre.y / (2 * cell)) * 2 * cell
      const minimumX = centreX + block.minimumX * cell - margin
      const maximumX = centreX + block.maximumX * cell + margin
      const minimumY = centreY + block.minimumY * cell - margin
      const maximumY = centreY + block.maximumY * cell + margin
      // Sea level bends away from the plane with the Earth: by the farthest point from its anchor (the block's lowest).
      const farthestSquared = Math.max(minimumX * minimumX, maximumX * maximumX) + Math.max(minimumY * minimumY, maximumY * maximumY)
      const minimumZ = -farthestSquared * curvature + lowestLevel - CULL_LEVEL_MARGIN_METERS - verticalMargin
      const maximumZ = highestLevel + CULL_LEVEL_MARGIN_METERS + verticalMargin

      if (!boxInFrustum(minimumX, maximumX, minimumY, maximumY, minimumZ, maximumZ, scratchMatrix, scratchFrustum)) continue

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
    if (!(heightMeters >= 0) || !Number.isFinite(heightMeters)) {
      throw new Error(`WaveMesh: the surf's height must be a finite number of metres of at least 0, got ${heightMeters}.`)
    }

    if (!(periodSeconds > 0) || !Number.isFinite(periodSeconds)) {
      throw new Error(`WaveMesh: the surf's period must be a positive number of seconds, got ${periodSeconds}.`)
    }

    if (!Number.isFinite(directionDegrees)) {
      throw new Error(`WaveMesh: the surf's direction must be a finite number of degrees (270: from the west), got ${directionDegrees}.`)
    }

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
  sampleSurface(plane: Node<'vec2'>): { displacement: Node<'vec3'>; slope: Node<'vec2'>; heightAboveSeaMeters: Node<'float'>; water: Node<'float'> } {
    const { levels } = this
    const resolution = this.resolutionNode as unknown as Node<'float'>
    const offset = abs(plane.sub(this.centre))
    const distance = max(offset.x, offset.y)
    // The innermost ring that reaches the point draws it (each ring is `resolution` of its cells from centre to edge).
    const level = clamp(ceil(log2(distance.div(this.cellSize.mul(resolution)).max(1e-6))), 0, levels - 1)
    const cell = this.cellSize.mul(exp2(level))
    const cells = distance.div(cell)
    const morph = morphAt(cells, resolution)
    const ground = this.groundAt(plane)
    const outerFade = select(level.greaterThan(levels - 1.5), float(1).sub(smoothstep(resolution.mul(0.5), resolution.mul(0.85), cells)), float(1)).mul(
      this.active,
    )
    const amplitude = outerFade.mul(ground.calm)
    const spacing = cell.mul(morph.add(1)) as unknown as Node<'float'>
    const fade = outerFade.mul(this.shallowsWeight)
    const surf = this.surfAt(plane, ground, spacing, fade as unknown as Node<'float'>)
    // As the vertices: the interactive waves fade with the outer ring only.
    const wake = this.interactionAt(plane, spacing).mul(outerFade)
    const displacement = this.surface
      .sampleDisplacement(plane, spacing, ground.depthWeights)
      .mul(amplitude)
      .add(surf.displacement)
      .add(vec3(0, 0, wake.x))
    const displacementHeight = displacement.z

    return {
      displacement: displacement as unknown as Node<'vec3'>,
      slope: this.surface
        .sampleSlope(plane, spacing, ground.depthWeights)
        .mul(amplitude)
        .add(wake.yz)
        .add(this.surfSlope(surf.towardsShore, surf.phase, surf.amplitudeMeters, surf.wavenumber, surf.lean)) as unknown as Node<'vec2'>,
      // The water's level over the plane, put back over the ellipsoid's curve: over sea level at the point.
      heightAboveSeaMeters: ground.surfaceMeters.add(plane.dot(plane).mul(this.curvature)).mul(this.active).add(displacementHeight) as unknown as Node<'float'>,
      water: ground.water,
    }
  }

  /**
   * The ground at a point of the plane: the water's level over the plane (sea level, the Earth's curvature applied, where
   * the cache knows nothing), whether it is water, its depth, and how much the waves keep there: each cascade shaped by
   * the depth (`depthWeights`: the long waves feel the bottom first, `WaveSurface.depthWeights`), then all calmed where
   * the sea they make would break in the shallows (when the depth is known), and flat over the last metres of the shore.
   * `waveDepthMeters` is the depth they take (`WAVE_UNKNOWN_DEPTH_METERS` where it is not known).
   */
  protected groundAt(plane: Node<'vec2'>): WaveGround & {
    calm: Node<'float'>
    depthWeights: Node<'float'>[]
    waveDepthMeters: Node<'float'>
    shore: WaveShore
    shallowMeters: Node<'float'>
    seafloor: WaveSeafloor
  } {
    const bend = plane.dot(plane).mul(this.curvature).negate() as unknown as Node<'float'>
    const ground = this.ground.sample(plane, bend)
    const shore = this.ground.sampleShore(plane)
    // Elevation models fill the sea with sea level where they hold no depth (as for the seafloor's colour): no depth there,
    // and none for water above sea level (a lake), whose depth the elevation does not give. There, a beach's slope from
    // the nearest shore stands for it (very deep where no shore is in reach).
    const elevationKnown = smoothstep(0.05, 0.5, ground.depthMeters).mul(this.depthWeight).mul(ground.known)
    // The bathymetry (`Water.bathymetry`), where its tiles are drawn: measured from the water's own level, so a lake's
    // depth comes out right. A model that holds only the water's surface there (most DEMs over lakes) gives no depth.
    const bathymetry = this.ground.sampleSeafloor(plane)
    const bathymetryDepth = max(ground.surfaceMeters.sub(bend).sub(bathymetry.elevationMeters), 0)
    const bathymetryKnown = bathymetry.known.mul(smoothstep(0.05, 0.5, bathymetryDepth))
    // The bathymetry's depth wins as it becomes known, blended in so its tiles streaming in leave no step.
    const depthKnown = max(elevationKnown, bathymetryKnown)
    const measuredMeters = mix(ground.depthMeters, bathymetryDepth, bathymetryKnown.div(max(depthKnown, 1e-4))) as unknown as Node<'float'>
    const sloping = float(UNKNOWN_SHALLOW_METERS).add(max(shore.distanceMeters, 0).mul(this.seafloorSlope).sub(UNKNOWN_SHALLOW_METERS).mul(shore.known))
    const shallowMeters = sloping.add(measuredMeters.sub(sloping).mul(depthKnown)) as unknown as Node<'float'>
    // The seafloor shown through the water: the bathymetry's or the terrain's where they hold the depth, else the shore's
    // slope. Its depth stays the slope's where the shore is half known, so the weights alone fade it. The terrain's sea
    // beyond the mesh shows the terrain's depth too, but neither the bathymetry nor the slope: those fade with the mesh.
    // Its depth takes the bathymetry's with the camera's height too (`shallowsWeight`): high up, where the mesh is about
    // to give way to the terrain's sea, it shows the terrain's depth that sea shows.
    const bathymetryShown = bathymetryKnown.mul(this.shallowsWeight)
    const shownKnown = max(elevationKnown, bathymetryShown)
    const shownMeters = mix(ground.depthMeters, bathymetryDepth, bathymetryShown.div(max(shownKnown, 1e-4)))
    const seafloor: WaveSeafloor = {
      depthMeters: mix(max(shore.distanceMeters, 0).mul(this.seafloorSlope), shownMeters, shownKnown) as unknown as Node<'float'>,
      elevationWeight: elevationKnown as unknown as Node<'float'>,
      shoreWeight: max(bathymetryKnown, shore.known.mul(this.seafloorFromShore)) as unknown as Node<'float'>,
    }
    // The depth shapes each cascade (the TMA spectrum for the wind's sea, shoaling for the swell), where the terrain or
    // the bathymetry gives it only. The beach's slope stands for it for the surf alone: the shore map it comes from is
    // redrawn as the camera moves, and the open sea must not change with it.
    const waveDepth = float(UNKNOWN_SHALLOW_METERS).add(measuredMeters.sub(UNKNOWN_SHALLOW_METERS).mul(depthKnown)) as unknown as Node<'float'>
    const depthWeights = this.surface.depthWeights(waveDepth)
    // Then the waves break where the sea they make stands taller than `WAVE_BREAKING_DEPTH_RATIO` of the depth: calmed
    // there, on its height after the depth shaped it, so the two never damp it twice.
    const shapedHeight = this.significantWaveHeightMeters.mul(this.surface.depthShapedHeightRatio(depthWeights)) as unknown as Node<'float'>
    const shallows = breakingFactorNode(waveDepth, shapedHeight)
    const atShore = smoothstep(0.5, 1, ground.water)

    return { ...ground, shore, shallowMeters, seafloor, depthWeights, waveDepthMeters: waveDepth, calm: shallows.mul(atShore) as unknown as Node<'float'> }
  }

  /**
   * Where the surf's crests lie and which way they run at a point of the plane. Refracted (`refraction`, once solved over
   * the point): the swell's phase from offshore, its crests bent towards the shallows, round headlands and into bays, and
   * faded where no ray reaches (behind an island). Else, as a fallback, a train running straight at the nearest shore,
   * its phase following a beach's slope from it (`surfPhase`) so its crests keep their spacing. The two hand over by
   * height, never by phase: `reach` dips to 0 where the refraction's `presence` crosses one half (near its square's edge,
   * and through the crossfade when a solve is published). The phase falls along the way the waves run (`towards`):
   * crests are where `phase + ω t` is a whole number of turns.
   */
  protected surfCourse(plane: Node<'vec2'>, shore: WaveShore): { phase: Node<'float'>; towards: Node<'vec2'>; reach: Node<'float'> } {
    const refracted = this.refraction.sample(plane)
    const fromShore = surfPhaseNode(
      this.surfDeepWavenumber as unknown as Node<'float'>,
      max(shore.distanceMeters, 0) as unknown as Node<'float'>,
      this.seafloorSlope as unknown as Node<'float'>,
    )
    const solved = refracted.presence.greaterThan(0.5)
    const handOver = abs(refracted.presence.mul(2).sub(1))

    return {
      phase: select(solved, refracted.phase.negate(), fromShore) as unknown as Node<'float'>,
      towards: select(solved, refracted.towards, shore.towardsShore) as unknown as Node<'vec2'>,
      reach: select(solved, smoothstep(0.1, 0.6, refracted.lit), float(1)).mul(handOver) as unknown as Node<'float'>,
    }
  }

  /**
   * The surf at a point of the plane: a train of waves coming in along `surfCourse` (refracted from offshore, or running
   * straight at the nearest shore before a solve), shortening and steepening over the shallows (Eckart's dispersion and the shoaling of their
   * energy flux), leaning forward, then breaking where they would stand taller than `WAVE_BREAKING_DEPTH_RATIO` of the
   * depth, beyond which they shrink with it. It fades in where the water is shallower than half its wavelength (where
   * waves start to feel the bottom), out where the vertices lie too far apart to draw it (`spacingMeters`) and behind
   * land no ray of it reaches. Its height and breaking follow the depth itself.
   */
  protected surfAt(
    plane: Node<'vec2'>,
    ground: { water: Node<'float'>; shore: WaveShore; shallowMeters: Node<'float'> },
    spacingMeters: Node<'float'>,
    fade: Node<'float'>,
  ): WaveSurf {
    const { shore, shallowMeters } = ground
    const deep = this.surfDeepWavenumber as unknown as Node<'float'>
    const deepLength = float(2 * Math.PI).div(deep)
    const depth = max(shallowMeters, 0.2) as unknown as Node<'float'>
    const wavenumber = shallowWavenumberNode(deep, depth)
    const height = this.surfHeightMeters.mul(shoalingCoefficientNode(wavenumber.mul(depth) as unknown as Node<'float'>))
    const limit = depth.mul(WAVE_BREAKING_DEPTH_RATIO)
    const breaking = smoothstep(0.8, 1, height.div(limit))
    // Sets of bigger waves, and crests that rise and fall along the shore, so the lines are never ruled.
    const course = this.surfCourse(plane, shore)
    const phase = course.phase
    const sets = cos(phase.add(this.surfTimePhase).mul(1 / 7))
      .mul(0.2)
      .add(0.8)
    const along = sin(plane.dot(vec2(0.0071, 0.0053)).add(1.3))
      .mul(sin(plane.dot(vec2(-0.0043, 0.0089))))
      .mul(0.25)
      .add(0.75)
    const wavelength = float(2 * Math.PI).div(wavenumber)
    const present = shore.known
      .mul(course.reach)
      .mul(float(1).sub(smoothstep(deepLength.mul(0.25), deepLength.mul(0.5), depth)))
      .mul(smoothstep(0.5, 1, ground.water))
      .mul(fade)
    // The waves themselves only where the vertices lie close enough to draw them, and the shore map (whose texels grow
    // with the camera's height) places their crests well enough; the surf zone's foam and sand everywhere.
    const mapTexelMeters = this.ground.halfSizeMeters.mul(2 / this.ground.texels)
    const resolved = float(1)
      .sub(smoothstep(wavelength.mul(1 / 4), wavelength.mul(1 / 2), spacingMeters))
      .mul(float(1).sub(smoothstep(wavelength.mul(0.5), wavelength, mapTexelMeters)))
    const amplitude = min(height, limit).mul(0.5).mul(sets).mul(along).mul(present).mul(resolved) as unknown as Node<'float'>
    // Gerstner: the water turns in orbits, gathering under the crests; `Q A k` grows to `SURF_BREAKING_LEAN` as they break.
    const lean = min(amplitude.mul(wavenumber), breaking.mul(SURF_BREAKING_LEAN - SURF_LEAN).add(SURF_LEAN)) as unknown as Node<'float'>
    const now = phase.add(this.surfTimePhase)
    const towards = course.towards
    const horizontal = towards.mul(sin(now).mul(lean).div(wavenumber))

    return {
      displacement: vec3(horizontal, cos(now).mul(amplitude)) as unknown as Node<'vec3'>,
      towardsShore: towards,
      phase,
      amplitudeMeters: amplitude,
      wavenumber,
      lean,
      breaking: breaking.mul(present) as unknown as Node<'float'>,
      resolved: resolved as unknown as Node<'float'>,
    }
  }

  /**
   * The surf's slope where its phase from the shore is `phase`: `A k sin φ` towards the shore, over how much the crests
   * gather (`1 − Q A k cos φ`), so the crests are sharp and the troughs broad.
   */
  protected surfSlope(towards: Node<'vec2'>, phase: Node<'float'>, amplitude: Node<'float'>, wavenumber: Node<'float'>, lean: Node<'float'>): Node<'vec2'> {
    const now = phase.add(this.surfTimePhase)
    const gathered = max(float(1).sub(lean.mul(cos(now))), 0.15)

    return towards.mul(amplitude.mul(wavenumber).mul(sin(now)).div(gathered)) as unknown as Node<'vec2'>
  }

  /**
   * The surf zone's foam density, 0 to 1: thick on the breaking crests' front (the shoreward side), left behind them as
   * they run on and thinning until the next crest (the bore's whitewater), over a lasting sheen of foam where the surf
   * breaks. Broken into patches by the caller.
   */
  protected surfFoam(phase: Node<'float'>, breaking: Node<'float'>, resolved: Node<'float'>): Node<'float'> {
    const now = phase.add(this.surfTimePhase)
    const crest = smoothstep(0.3, 1, cos(now.add(0.5)))
    // How far behind the last crest, a turn being one wave: the crest leaves the water seaward of it, at larger phases.
    const behind = fract(now.div(2 * Math.PI))
    const wake = exp(behind.mul(-SURF_WHITEWATER_DECAY)).mul(SURF_WHITEWATER_DENSITY)
    // Where the waves are not resolved, their crests would alias: the foam's mean over a wave instead.
    const foam = mix(float(SURF_FOAM_MEAN_DENSITY), max(crest, wake.add(SURF_ZONE_FOAM_DENSITY)), resolved)

    return breaking.mul(foam).clamp(0, 1) as unknown as Node<'float'>
  }

  /** The vertex stage: the rings snapped to the camera, morphed between levels, and moved by the waves; sets `positionNode`. */
  protected buildVertexNodes(material: MeshPhysicalNodeMaterial) {
    const { surface } = this
    const resolution = this.resolutionNode as unknown as Node<'float'>
    const camera = this.centre
    const local = positionGeometry.xy
    const level = positionGeometry.z
    const cell = this.cellSize.mul(exp2(level))
    // Each ring snaps to twice its cells: the next ring's grid, so the inner ring's even vertices sit on it.
    const centre = floor(camera.div(cell.mul(2))).mul(cell.mul(2))
    const unmorphed = centre.add(local.mul(cell))
    const distance = abs(unmorphed.sub(camera))
    const cells = max(distance.x, distance.y).div(cell)
    const morph = morphAt(cells, resolution)
    const morphed = local.sub(fract(local.mul(0.5)).mul(2).mul(morph))
    const plane = centre.add(morphed.mul(cell))
    // The outer ring flattens to the plane before its edge, where the terrain's sea takes over.
    const outer = level.greaterThan(this.levels - 1.5)
    const amplitude = select(outer, float(1).sub(smoothstep(resolution.mul(0.5), resolution.mul(0.85), cells)), float(1))
    const ground = this.groundAt(plane as unknown as Node<'vec2'>)
    const spacing = cell.mul(morph.add(1)) as unknown as Node<'float'>
    // The shallows only the mesh knows (the surf, and below the seafloor from the bathymetry or the shore) fade with the
    // camera's height as well as with the outer ring: the terrain's sea, which knows neither, takes over with no step.
    const shallows = amplitude.mul(this.shallowsWeight)
    const surf = this.surfAt(plane as unknown as Node<'vec2'>, ground, spacing, shallows as unknown as Node<'float'>)
    // The interactive waves (wakes) carry on over the shallows: a boat's wake reaches the beach.
    const wakeHeight = this.interactionAt(plane as unknown as Node<'vec2'>, spacing).x.mul(amplitude)
    const displacement = surface
      .sampleDisplacement(plane as unknown as Node<'vec2'>, spacing, ground.depthWeights)
      .mul(amplitude.mul(ground.calm))
      .add(surf.displacement)
      .add(vec3(0, 0, wakeHeight))
    // On the water's own level: sea level with the Earth's curvature, or what the terrain draws (a lake, a geoid).
    const moved = plane.add(displacement.xy)

    material.positionNode = vec3(moved, displacement.z.add(ground.surfaceMeters))

    return { plane, moved, ground, shallows, surf, displacement }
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
          this.surfSlope(
            surfTowards,
            surfPhase,
            surfShape.x as unknown as Node<'float'>,
            max(surfShape.y, 1e-4) as unknown as Node<'float'>,
            surfShape.z as unknown as Node<'float'>,
          ),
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
    // Only over water, where it lies after the waves moved it (the terrain's sea gives way by the same map); beyond the
    // terrain's edge of the mesh (`coverage`), the terrain draws the sea.
    material.maskNode = this.coverage(drawnPlane).greaterThan(0.5).and(this.coversWater(drawnPlane))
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
 * Internal. How much of the shallows only the mesh knows shows with the camera this high over the sea, metres: all of them up to
 * `WAVE_MESH_SHALLOWS_FULL_HEIGHT_METERS`, none from `WAVE_MESH_MAXIMUM_CAMERA_HEIGHT_METERS`, smoothly between.
 * @example
 * // no-check
 * // const weight = shallowsWeightAt(cameraHeightMeters) // 1 low over the water, 0 from the mesh's maximum height
 */
export const shallowsWeightAt = (heightMeters: number): number => {
  const t = Math.min(
    Math.max((heightMeters - WAVE_MESH_SHALLOWS_FULL_HEIGHT_METERS) / (WAVE_MESH_MAXIMUM_CAMERA_HEIGHT_METERS - WAVE_MESH_SHALLOWS_FULL_HEIGHT_METERS), 0),
    1,
  )

  return 1 - t * t * (3 - 2 * t)
}

/**
 * Where the rings centre, into `target`: ahead of the camera on the plane along its view, by `WAVE_MESH_LOOK_AHEAD_SHARE`
 * of the distance to where the view's centre meets the sea, at most `WAVE_MESH_LOOK_AHEAD_HEIGHTS` camera heights. Under
 * the camera when it looks straight down (or up). `forward` is the view's direction in the plane's frame (x east, y
 * north, z up).
 * @example
 * import { lookAhead } from '@earthkit/water/nodes'
 * import { Vector2, Vector3 } from 'three'
 *
 * // A camera 50 m up looking north and down: the rings centre ahead of it.
 * const centre = lookAhead(new Vector2(0, 0), new Vector3(0, 0.8, -0.6), 50, new Vector2())
 */
export const lookAhead = (camera: Vector2, forward: Vector3, heightMeters: number, target: Vector2): Vector2 => {
  target.copy(camera)
  const along = Math.hypot(forward.x, forward.y)

  if (along < 1e-6 || !(heightMeters > 0)) return target

  // Where the view's centre meets the sea; the horizon when it looks level or up.
  const meetsSea = forward.z < 0 ? (heightMeters * along) / -forward.z : Infinity
  const ahead = Math.min(meetsSea * WAVE_MESH_LOOK_AHEAD_SHARE, heightMeters * WAVE_MESH_LOOK_AHEAD_HEIGHTS)

  return target.set(camera.x + (forward.x / along) * ahead, camera.y + (forward.y / along) * ahead)
}

/**
 * How far a ring's odd vertices have moved onto the next ring's grid, at `cells` of its cells from the camera: none
 * until past the next ring's hole (its edge lies up to `resolution / 2 + 1` of that ring's cells away, as the rings snap
 * apart), all of it before the next ring overlaps this one (up to 4 cells inside this ring's edge), so where both are
 * drawn they have the same shape.
 */
const morphAt = (cells: Node<'float'>, resolution: Node<'float'>): Node<'float'> => {
  return smoothstep(resolution.mul(0.55), resolution.sub(6), cells) as unknown as Node<'float'>
}

const checkResolution = (resolution: number): void => {
  if (!Number.isInteger(resolution) || resolution < 24 || resolution % 4 !== 0) {
    throw new Error(`WaveMesh: resolution must be a multiple of 4 of at least 24 (cells from the centre to a ring's edge), got ${resolution}.`)
  }
}

/**
 * The rings: the innermost a full grid of `2 resolution` cells a side, each other ring the same grid at twice the cell
 * size with its middle left out, overlapping the ring inside by one cell (the rings snap independently, up to one cell
 * apart). Positions hold the vertex's cell coordinates in its ring (x, y) and the ring (z). The triangles run block by
 * block, a ring's grid split into `WAVE_MESH_BLOCKS_PER_SIDE` blocks a side, listed in `geometry.userData.blocks`
 * (`WaveMeshBlock`, empty blocks left out), so a camera can draw only the blocks in its view; one group draws them all.
 * @example
 * import { createRings } from '@earthkit/water/nodes'
 *
 * const geometry = createRings(64, 8)
 */
export const createRings = (resolution: number, levels: number): BufferGeometry => {
  const side = 2 * resolution + 1
  const hole = resolution / 2 - 1
  const blockCells = (2 * resolution) / WAVE_MESH_BLOCKS_PER_SIDE
  const positions: number[] = []
  const indices: number[] = []
  const blocks: WaveMeshBlock[] = []

  for (let level = 0; level < levels; level++) {
    const first = positions.length / 3

    for (let row = 0; row < side; row++) {
      for (let column = 0; column < side; column++) positions.push(column - resolution, row - resolution, level)
    }

    for (let blockRow = 0; blockRow < WAVE_MESH_BLOCKS_PER_SIDE; blockRow++) {
      for (let blockColumn = 0; blockColumn < WAVE_MESH_BLOCKS_PER_SIDE; blockColumn++) {
        const start = indices.length

        for (let row = blockRow * blockCells; row < (blockRow + 1) * blockCells; row++) {
          for (let column = blockColumn * blockCells; column < (blockColumn + 1) * blockCells; column++) {
            const x = column - resolution
            const y = row - resolution

            // Cells wholly inside the hole belong to the ring inside.
            if (level > 0 && x >= -hole && x + 1 <= hole && y >= -hole && y + 1 <= hole) continue

            const a = first + row * side + column
            const b = a + 1
            const c = a + side
            const d = c + 1

            // Every cell split along the same diagonal (lower left to upper right): a morphed block of four cells then takes
            // exactly the shape of the coarser ring's cell, so nothing pops when cells pass from one ring to the next.
            indices.push(a, b, d, a, d, c)
          }
        }

        if (indices.length === start) continue

        const minimumX = blockColumn * blockCells - resolution
        const minimumY = blockRow * blockCells - resolution

        blocks.push({ level, start, count: indices.length - start, minimumX, maximumX: minimumX + blockCells, minimumY, maximumY: minimumY + blockCells })
      }
    }
  }

  const geometry = new BufferGeometry()

  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  geometry.setIndex(new BufferAttribute(positions.length / 3 > 65535 ? new Uint32Array(indices) : new Uint16Array(indices), 1))
  geometry.addGroup(0, indices.length, 0)
  geometry.userData.blocks = blocks

  return geometry
}

/**
 * Whether a box of the plane, its corners carried into the world by `matrix`, can meet `frustum`: false only when all
 * eight corners lie outside one of its planes.
 */
const boxInFrustum = (
  minimumX: number,
  maximumX: number,
  minimumY: number,
  maximumY: number,
  minimumZ: number,
  maximumZ: number,
  matrix: Matrix4,
  frustum: Frustum,
): boolean => {
  for (let corner = 0; corner < 8; corner++) {
    scratchCorners[corner]!.set(corner & 1 ? maximumX : minimumX, corner & 2 ? maximumY : minimumY, corner & 4 ? maximumZ : minimumZ).applyMatrix4(matrix)
  }

  for (let index = 0; index < 6; index++) {
    const plane = frustum.planes[index]!
    let outside = 0

    for (let corner = 0; corner < 8; corner++) if (plane.distanceToPoint(scratchCorners[corner]!) < 0) outside++

    if (outside === 8) return false
  }

  return true
}

/** The way a wave from `fromDegrees` (clockwise from north, where it comes from) runs: radians from east towards north. */
const directionTowards = (fromDegrees: number): number => {
  return Math.PI / 2 - ((fromDegrees + 180) * Math.PI) / 180
}

/** Blocks a side of each ring's grid: `update` draws only those that can be in the camera's view. */
const WAVE_MESH_BLOCKS_PER_SIDE = 4
/**
 * How far the waves and the surf can move a vertex, in significant wave heights (and surf heights): the highest crests
 * reach about 1.25 of it, sideways by the choppiness as much, the surf's about one, and a swell shoaling over the
 * shallows grows by up to about 1.6 before it breaks.
 */
const CULL_WAVE_HEIGHTS = 3.2
/** Cells a block's bounds widen by, for the GPU snapping its ring in single precision a step apart from the CPU. */
const CULL_ROUNDING_CELLS = 2
/** The lowest water level on land, metres above sea level: the Dead Sea's, and falling. */
const LOWEST_WATER_LEVEL_METERS = -440
/** Metres a block's bounds reach past the lowest and the highest level, for the geoid and the terrain's rounding. */
const CULL_LEVEL_MARGIN_METERS = 20

const scratchCentre = new Vector2()
const scratchMatrix = new Matrix4()
const scratchViewProjection = new Matrix4()
const scratchFrustum = new Frustum()
const scratchCorners = Array.from({ length: 8 }, () => new Vector3())
/** The depth taken where neither the terrain nor a shore gives one, metres: deep enough that no wave feels the bottom. */
const UNKNOWN_SHALLOW_METERS = WAVE_UNKNOWN_DEPTH_METERS
