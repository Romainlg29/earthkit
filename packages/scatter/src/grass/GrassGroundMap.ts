import type { Terrain, TerrainTilesDrawing } from '@earthkit/globe'
import { terrainNormalEastNorthUp } from '@earthkit/globe/nodes'
import { compileInBackground, onBackgroundCompilationSettled } from '@earthkit/globe/rendering'
import { Color, FloatType, Matrix4, NearestFilter, OrthographicCamera, RenderTarget, RGBAFormat, Vector2, type Camera, type Object3D } from 'three'
import { clamp, float, floor, fract, int, ivec2, max, mix, step, textureLoad, uniform, vec4 } from 'three/tsl'
import { MeshBasicNodeMaterial, NoBlending, type Node, type UniformNode, type WebGPURenderer } from 'three/webgpu'

import { grassGrowthNode, type GrassNodes } from './meadowShading.js'

/** Texels along the map's side. */
const GROUND_MAP_SIZE = 512
/** How much farther than the farthest blade the map reaches: room for the camera to move before it is drawn again. */
const REACH = 1.2
/** The map's camera stands this high over the ground under the viewer, metres, and sees as far below it. */
const CAMERA_HEIGHT_METERS = 1000
/** The least time between two draws for tiles alone (one shown or hidden), milliseconds: they change nearly every frame on the move. */
const TILE_REFRESH_MILLISECONDS = 150

/** What a draw of the map needs of the frame. */
export interface GroundMapFrame {
  renderer: WebGPURenderer
  terrain: Terrain
  earth: Object3D
  camera: Camera
  /** The camera on the plane and the ground's height under it, metres of the plane's anchor. */
  east: number
  north: number
  groundUp: number
}

/**
 * Internal: the ground around the camera drawn from above, for the blades to stand on: its height, how much grass grows on
 * it and its normal, from the very tiles on screen, so roots never float over a coarser or finer level of detail.
 * @internal
 */
export class GrassGroundMap {
  /** The height every texel is measured from, metres over the plane's anchor: small numbers for the shader. */
  baseUp = 0
  /** The map's centre on the plane, metres. */
  readonly centre = new Vector2()
  /** The blades' origin from the map's centre, metres: `follow` keeps it. */
  readonly originFromCentre: UniformNode<'vec2', Vector2> = uniform(new Vector2())
  protected readonly halfSize: UniformNode<'float', number> = uniform(1)
  protected readonly base: UniformNode<'float', number> = uniform(0)
  protected readonly target = new RenderTarget(GROUND_MAP_SIZE, GROUND_MAP_SIZE, {
    type: FloatType,
    format: RGBAFormat,
    minFilter: NearestFilter,
    magFilter: NearestFilter,
    generateMipmaps: false,
    depthBuffer: true,
  })

  protected readonly camera = new OrthographicCamera()
  protected readonly material = new MeshBasicNodeMaterial()
  protected readonly drawing: TerrainTilesDrawing = { material: this.material, clearColor: new Color(0, 0, 0), clearAlpha: 0 }
  protected readonly stopListening: () => void
  protected compiled = false
  protected dirty = true
  protected drawnTerrain: Terrain | null = null
  protected drawnTilesVersion = -1
  protected drawnExaggeration = Number.NaN
  protected drawnPlaneVersion = -1
  protected drawnCoverageVersion = -1
  protected drawnAtMilliseconds = -Infinity
  /** Counts the draws. */
  version = 0

  constructor(protected readonly nodes: GrassNodes) {
    const point = nodes.plane.fragment()

    this.target.texture.name = 'GrassGroundMap'
    this.camera.matrixAutoUpdate = false
    this.camera.matrixWorldAutoUpdate = false
    this.material.name = 'GrassGroundMap'
    this.material.blending = NoBlending
    this.material.outputNode = vec4(
      point.z.sub(this.base),
      grassGrowthNode(nodes, point.xy as unknown as Node<'vec2'>),
      terrainNormalEastNorthUp.x,
      terrainNormalEastNorthUp.y,
    )
    compileInBackground(this.material, {
      onlyBeforeFirstDraw: true,
      onReady: () => {
        this.compiled = true
        this.invalidate()
        this.onReady?.()
      },
    })
    // A tile whose own shader still compiled was left out of the draw: drawn again as compiles settle.
    this.stopListening = onBackgroundCompilationSettled(() => this.invalidate())
  }

  /** Called once its shader has compiled: the host draws a frame. */
  onReady: (() => void) | null = null

  /** Whether blades can stand on it. */
  get ready(): boolean {
    return this.compiled && this.version > 0 && !Number.isNaN(this.drawnExaggeration)
  }

  /** Draws it again at the next `update`. */
  invalidate(): void {
    this.dirty = true
  }

  /** How far the map reaches from its centre. */
  setReach(distanceMeters: number): void {
    const half = distanceMeters * REACH

    if (half === this.halfSize.value) return

    this.halfSize.value = half
    this.invalidate()
  }

  /**
   * Draws the map again where the camera has left its middle, or the ground changed. Leaves the plane following `camera`.
   *
   * @hot
   */
  update(frame: GroundMapFrame): void {
    if (!this.outdated(frame)) return

    const { renderer, terrain, earth, camera, groundUp } = frame
    const { plane, coverage } = this.nodes
    const half = this.halfSize.value
    const texel = (2 * half) / GROUND_MAP_SIZE
    const map = this.camera

    // On whole texels, so that the ground reads the same from one draw to the next.
    this.centre.set(Math.round(frame.east / texel) * texel, Math.round(frame.north / texel) * texel)
    this.baseUp = groundUp
    this.base.value = groundUp
    map.left = -half
    map.right = half
    map.top = half
    map.bottom = -half
    map.near = 0
    map.far = 2 * CAMERA_HEIGHT_METERS
    map.updateProjectionMatrix()
    map.matrixWorld
      .multiplyMatrices(earth.matrixWorld, plane.frame)
      .multiply(scratchMatrix.makeTranslation(this.centre.x, this.centre.y, groundUp + CAMERA_HEIGHT_METERS))
    map.matrixWorldInverse.copy(map.matrixWorld).invert()
    plane.follow(map, earth)
    const drawn = terrain.renderTiles(renderer, map, this.target, this.drawing)

    plane.follow(camera, earth)
    this.dirty = false
    this.drawnTerrain = terrain
    this.drawnTilesVersion = terrain.visibleTilesVersion
    this.drawnExaggeration = terrain.exaggeration
    this.drawnPlaneVersion = plane.version
    this.drawnCoverageVersion = coverage.version
    this.drawnAtMilliseconds = performance.now()
    if (drawn && this.compiled) this.version++
  }

  /** The ground at a point (metres from the blades' origin), in a vertex shader: height over `baseUp`, growth, normal east and north. */
  sample(point: Node<'vec2'>): Node<'vec4'> {
    const size = GROUND_MAP_SIZE
    const local = point.add(this.originFromCentre).div(this.halfSize)
    // Rows run from the north.
    const texel = clamp(texelCoordinates(local, size), 0, size - 2)
    const corner = floor(texel)
    const between = fract(texel)
    const read = (column: number, row: number): Node<'vec4'> =>
      textureLoad(this.target.texture, ivec2(int(corner.x).add(column), int(corner.y).add(row))) as unknown as Node<'vec4'>
    const north = mix(read(0, 0), read(1, 0), between.x)
    const south = mix(read(0, 1), read(1, 1), between.x)
    const inside = step(max(local.x.abs(), local.y.abs()), float(0.99))
    const ground = mix(north, south, between.y)

    return vec4(ground.x, ground.y.mul(inside), ground.zw) as unknown as Node<'vec4'>
  }

  dispose(): void {
    this.stopListening()
    this.target.dispose()
    this.material.dispose()
  }

  /** @hot */
  protected outdated({ terrain, east, north }: GroundMapFrame): boolean {
    const { plane, coverage } = this.nodes
    const slack = this.halfSize.value * (1 - 1 / REACH) * 0.8

    if (
      this.dirty ||
      terrain !== this.drawnTerrain ||
      terrain.exaggeration !== this.drawnExaggeration ||
      plane.version !== this.drawnPlaneVersion ||
      coverage.version !== this.drawnCoverageVersion ||
      (east - this.centre.x) * (east - this.centre.x) + (north - this.centre.y) * (north - this.centre.y) > slack * slack
    ) {
      return true
    }

    return terrain.visibleTilesVersion !== this.drawnTilesVersion && performance.now() - this.drawnAtMilliseconds > TILE_REFRESH_MILLISECONDS
  }

  /** True while tiles changed since the last draw and it waits for its turn. */
  get stale(): boolean {
    return this.drawnTerrain !== null && this.drawnTerrain.visibleTilesVersion !== this.drawnTilesVersion
  }
}

const scratchMatrix = new Matrix4()

/** A point of the map (-1 to 1, north up) in texels from its north-west corner, at texel centres. */
const texelCoordinates = (local: Node<'vec2'>, size: number): Node<'vec2'> =>
  vec4(local.x.mul(0.5).add(0.5), float(0.5).sub(local.y.mul(0.5)), 0, 0)
    .xy.mul(size)
    .sub(0.5) as unknown as Node<'vec2'>
