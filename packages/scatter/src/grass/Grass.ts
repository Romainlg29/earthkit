import type { Earth } from '@earthkit/globe'
import { earthCenteredToGeodetic, type GeodeticRadians } from '@earthkit/globe/geodesy'
import { GroundPlane } from '@earthkit/globe/nodes'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext, type PluginFrame } from '@earthkit/globe/plugin'
import { compileInBackground } from '@earthkit/globe/rendering'
import { Group, Matrix4, Mesh, Vector2, Vector3, type InstancedBufferAttribute, type InstancedBufferGeometry, type PerspectiveCamera } from 'three'
import type { MeshStandardNodeMaterial, WebGPURenderer } from 'three/webgpu'

import type { ScatterDensitySampler } from '../scatterTypes.js'
import { GRASS_CHUNK_BLADES, GrassChunks, grassFieldAt, type GrassView } from './GrassChunks.js'
import { GrassCoverage, type CoverageFrame } from './GrassCoverage.js'
import { GrassGroundMap, type GroundMapFrame } from './GrassGroundMap.js'
import { createGrassGeometry, createGrassMaterial, GRASS_CHUNK_ATTRIBUTE } from './grassMaterial.js'
import { GrassPattern } from './grassNoise.js'
import { resolveGrassSettings, type GrassSettings } from './grassSettings.js'
import { GrassUniforms } from './grassUniforms.js'
import { createMeadowShading, type GrassNodes } from './meadowShading.js'

/** How far north, south, east or west of its field's middle the camera may go before the grass is laid from the field it is over, metres: just past the border. */
const RELAY_METERS = 5900
/** Quads along a blade near the camera, and beyond `GRASS_LAST_NEAR_LEVEL`. */
const GRASS_NEAR_SEGMENTS = 3
const GRASS_FAR_SEGMENTS = 1
/** The flutter's frequency, radians per second. */
const FLUTTER_RADIANS_PER_SECOND = 7

/** What a `Grass` is made with: its settings, its name and where it grows. */
export interface GrassOptions extends Partial<GrassSettings> {
  /** Unique on the earth. Default: `'grass'`. */
  name?: string
  /**
   * Where grass grows, 0 to 1 around the camera: a `ScatterDensityMap` (land cover), a `ScatterFeatureMap` (meadows and
   * parks of a map), or your own. Slope, elevation and water still apply. Default: everywhere they allow.
   */
  densityMap?: ScatterDensitySampler | null
}

/** What `Grass.inspect` tells: what was drawn last frame. */
export interface GrassInspection {
  /** Whether blades were drawn: near enough to the ground, on the globe, with the ground read. */
  drawn: boolean
  chunks: number
  blades: number
  drawCalls: number
  /** Whether a density map is being read. */
  reading: boolean
}

/** Scratch of one frame, reused. */
interface FrameScratch {
  view: GrassView
  position: GeodeticRadians
  coverage: CoverageFrame
  ground: GroundMapFrame | null
}

const earthInverse = new Matrix4()
const planeToClip = new Matrix4()
const cameraEarth = new Vector3()
const drawingSize = new Vector2()
const axisEast = new Vector3()
const axisNorth = new Vector3()
const axisUp = new Vector3()

/**
 * Grass on the terrain, as a plugin: blades around the camera, each standing on the ground drawn that frame, thinning out
 * and widening with distance, and past the last one a meadow shaded on the ground in the same colours, patches and gusts.
 * It grows where the slope, the elevation and the water allow, and a `densityMap` picks it further. Two draw calls, on both
 * backends; hidden on the flat map. `<Grass>` in `@earthkit/scatter/react` makes one.
 *
 * @example
 * import { Grass } from '@earthkit/scatter/grass'
 *
 * const grass = new Grass({ bladeHeightMeters: 0.6, windSpeedMetersPerSecond: 8, slopeDegrees: [0, 30] })
 * earth.addPlugin(grass)
 * grass.setSettings({ ...grass.settings, dryness: 0.7 })
 */
export class Grass implements EarthPlugin {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  protected settingsValue: GrassSettings
  protected densityMapValue: ScatterDensitySampler | null = null
  protected earth: Earth | null = null
  protected readonly plane = new GroundPlane()
  protected readonly uniforms = new GrassUniforms()
  protected readonly pattern = new GrassPattern()
  protected readonly coverage = new GrassCoverage()
  protected readonly nodes: GrassNodes = { uniforms: this.uniforms, pattern: this.pattern, coverage: this.coverage, plane: this.plane }
  protected readonly chunks = new GrassChunks()
  protected readonly group = new Group()
  protected ground: GrassGroundMap | null = null
  protected material: MeshStandardNodeMaterial | null = null
  protected meshes: Mesh<InstancedBufferGeometry, MeshStandardNodeMaterial>[] = []
  protected materialReady = false
  protected placed = false
  protected flutterRadians = 0
  /** The ground's height under the camera last frame, metres over the ellipsoid: kept where no tile answers. */
  protected groundHeightMeters: number | null = null
  protected readonly scratch: FrameScratch = {
    view: { east: 0, north: 0, heightAboveGround: 0, groundUp: 0 },
    position: { longitude: 0, latitude: 0, heightMeters: 0 },
    coverage: { plane: this.plane, position: { longitude: 0, latitude: 0, heightMeters: 0 } },
    ground: null,
  }

  constructor({ name = 'grass', densityMap = null, ...settings }: GrassOptions = {}) {
    if (typeof name !== 'string' || name.length === 0) throw new Error('Grass: give it a non-empty `name`, or leave it out for "grass".')

    this.name = name
    this.group.name = name
    this.group.visible = false
    this.group.matrixAutoUpdate = false
    this.scratch.coverage.position = this.scratch.position
    this.settingsValue = resolveGrassSettings(settings)
    this.applySettings()
    this.setDensityMap(densityMap)
  }

  /** The settings in effect: the defaults, overridden by those given. */
  get settings(): Readonly<GrassSettings> {
    return this.settingsValue
  }

  /** Changes the settings: the defaults, overridden by `settings` (one left out goes back to its default). No shader is rebuilt. */
  setSettings(settings: Partial<GrassSettings>): void {
    this.settingsValue = resolveGrassSettings(settings)
    this.applySettings()
    this.earth?.requestFrame()
  }

  /** What decides where grass grows, or null for everywhere the slope, the elevation and the water allow. */
  get densityMap(): ScatterDensitySampler | null {
    return this.densityMapValue
  }

  /** Grows grass by a density map's weights, or everywhere with null. */
  setDensityMap(densityMap: ScatterDensitySampler | null): void {
    if (densityMap !== null && typeof densityMap.sample !== 'function') {
      throw new Error('Grass: densityMap must be a ScatterDensityMap, a ScatterFeatureMap or an object with a `sample(region, size)` method.')
    }

    this.densityMapValue = densityMap
    this.coverage.setSampler(densityMap)
    this.earth?.requestFrame()
  }

  install(context: PluginContext): void {
    const { earth } = context

    this.earth = earth
    const ground = new GrassGroundMap(this.nodes)
    const material = createGrassMaterial(this.nodes, ground)

    this.ground = ground
    this.material = material
    this.materialReady = false
    this.coverage.onChange = () => earth.requestFrame()
    ground.onReady = () => earth.requestFrame()
    ground.setReach(this.settingsValue.distanceMeters)
    compileInBackground(material, {
      onReady: () => {
        this.materialReady = true
        earth.requestFrame()
      },
    })
    this.meshes = [GRASS_NEAR_SEGMENTS, GRASS_FAR_SEGMENTS].map(segments => this.createMesh(segments, material))
    this.group.add(...this.meshes)
    context.addObject(this.group)
    context.registerTerrainShading(createMeadowShading(`${this.name}:meadow`, this.nodes))
    context.onUpdate(frame => this.update(frame))
    context.onDispose(() => this.release())
  }

  uninstall(): void {
    this.coverage.dispose()
    this.pattern.dispose()
  }

  inspect(): GrassInspection {
    const { nearCount, farCount } = this.chunks
    const drawn = this.group.visible
    const chunks = drawn ? nearCount + farCount : 0

    return {
      drawn,
      chunks,
      blades: chunks * GRASS_CHUNK_BLADES ** 2,
      drawCalls: drawn ? Number(nearCount > 0) + Number(farCount > 0) : 0,
      reading: this.coverage.reading,
    }
  }

  protected applySettings(): void {
    const { spacingMeters, distanceMeters } = this.settingsValue

    this.uniforms.apply(this.settingsValue)
    this.chunks.configure(spacingMeters, distanceMeters)
    this.ground?.setReach(distanceMeters)
    this.ground?.invalidate()
  }

  protected createMesh(segments: number, material: MeshStandardNodeMaterial): Mesh<InstancedBufferGeometry, MeshStandardNodeMaterial> {
    const mesh = new Mesh(createGrassGeometry(segments), material)

    mesh.name = `${this.name} blades`
    // Culled by the chunk, in `GrassChunks`.
    mesh.frustumCulled = false
    mesh.receiveShadow = true
    mesh.raycast = () => {}

    return mesh
  }

  /** Frees what `install` made. */
  protected release(): void {
    for (const mesh of this.meshes) mesh.geometry.dispose()

    this.group.clear()
    this.group.visible = false
    this.meshes = []
    this.material?.dispose()
    this.material = null
    this.ground?.dispose()
    this.ground = null
    this.coverage.onChange = null
    this.earth = null
    this.placed = false
    this.groundHeightMeters = null
  }

  /** Stands the blades for this frame. Returns true while they move or wait for something. @hot */
  protected update(frame: PluginFrame): boolean {
    const { earth, camera, morph } = frame
    const { terrain } = earth

    this.follow(frame)
    this.coverage.update(this.scratch.coverage)
    if (morph > 0 || terrain === null || this.coverage.bare || !this.near(frame)) {
      this.group.visible = false
      this.chunks.nearCount = 0
      this.chunks.farCount = 0

      return this.settingsValue.windSpeedMetersPerSecond > 0 && morph < 1 && !this.coverage.bare && this.meadowInView()
    }

    const ground = this.ground!
    const { view } = this.scratch

    ground.update(this.groundFrame(frame, view))
    this.chunks.select(
      view,
      planeToClip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(earth.matrixWorld).multiply(this.plane.frame),
      camera,
    )
    this.uploadChunks()
    this.placeGroup(view, camera as PerspectiveCamera, frame.renderer)
    this.group.visible = ground.ready

    return this.settingsValue.windSpeedMetersPerSecond > 0 || ground.stale || !ground.ready || !this.materialReady
  }

  /** Follows the camera with the plane, laying it again from the field below once it is far, and rolls the wind on. @hot */
  protected follow({ earth, camera, deltaSeconds }: PluginFrame): void {
    const { position } = this.scratch
    const { windSpeedMetersPerSecond } = this.settingsValue
    const wind = this.uniforms.wind.value

    cameraEarth.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(earthInverse.copy(earth.matrixWorld).invert())
    earthCenteredToGeodetic(cameraEarth.x, cameraEarth.y, cameraEarth.z, position)
    this.plane.follow(camera, earth)
    const { x, y } = this.plane.camera.value

    // On this frame's camera, not the last one's: after a jump the coverage maps are sized by the plane where it now is.
    if (!this.placed || Math.max(Math.abs(x), Math.abs(y)) > RELAY_METERS) {
      this.layField(position)
      this.plane.follow(camera, earth)
    }

    // Gusts travel at the wind's speed over the grass; a pause (a hidden tab) does not send them off.
    const seconds = Math.min(deltaSeconds, 0.1)

    if (windSpeedMetersPerSecond === 0) return

    this.pattern.roll(windSpeedMetersPerSecond * seconds, wind.x, wind.y)
    this.flutterRadians = (this.flutterRadians + seconds * FLUTTER_RADIANS_PER_SECOND) % (Math.PI * 2)
    this.uniforms.flutter.value = this.flutterRadians
  }

  /** Lays the plane at the middle of the field a position lies in (`grassFieldAt`). */
  protected layField(position: Readonly<GeodeticRadians>): void {
    const field = grassFieldAt(position.longitude, position.latitude)

    // Fields are wider near the poles: still the same one.
    if (this.placed && field.longitude === this.plane.longitudeRadians && field.latitude === this.plane.latitudeRadians) return

    this.plane.place(field.longitude, field.latitude, 0)
    this.plane.frame.extractBasis(axisEast, axisNorth, axisUp)
    this.pattern.lay(this.plane.anchorEarthCentered, axisEast, axisNorth)
    this.uniforms.seed.value = field.seed >>> 0
    this.placed = true
  }

  /** Whether the camera is near enough to the ground for blades, filling `scratch.view`. @hot */
  protected near({ earth }: PluginFrame): boolean {
    const { position, view } = this.scratch
    const { distanceMeters } = this.settingsValue

    // Ground no higher than Everest: from above it there is nothing to ask.
    if (position.heightMeters > 9000 + distanceMeters) return false

    this.groundHeightMeters = earth.terrain!.sampleElevation(position.longitude, position.latitude) ?? this.groundHeightMeters
    if (this.groundHeightMeters === null) return false

    const camera = this.plane.camera.value

    view.east = camera.x
    view.north = camera.y
    view.heightAboveGround = position.heightMeters - this.groundHeightMeters
    view.groundUp = camera.z - view.heightAboveGround

    return view.heightAboveGround < distanceMeters
  }

  /** Whether the shaded meadow may show its gusts: the camera under twice its distance. @hot */
  protected meadowInView(): boolean {
    const { meadowDistanceMeters, meadowOpacity } = this.settingsValue
    // Gusts fade out by 1600 m (`createMeadowShading`): higher up nothing moves.
    const reach = Math.min(meadowDistanceMeters, 1600)

    return meadowOpacity > 0 && this.scratch.position.heightMeters - (this.groundHeightMeters ?? 0) < reach
  }

  /** @hot */
  protected groundFrame({ earth, camera, renderer }: PluginFrame, view: GrassView): GroundMapFrame {
    // oxlint-disable-next-line earthkit/no-allocation-in-hot-code -- once, then reused
    const ground = (this.scratch.ground ??= { renderer, terrain: earth.terrain!, earth, camera, east: 0, north: 0, groundUp: 0 })

    ground.renderer = renderer
    ground.terrain = earth.terrain!
    ground.earth = earth
    ground.camera = camera
    ground.east = view.east
    ground.north = view.north
    ground.groundUp = view.groundUp

    return ground
  }

  /** Hands the chunks picked to the two draws. @hot */
  protected uploadChunks(): void {
    const { near, far, nearCount, farCount } = this.chunks

    this.uploadTo(this.meshes[0]!, near, nearCount)
    this.uploadTo(this.meshes[1]!, far, farCount)
  }

  /** @hot */
  protected uploadTo(mesh: Mesh<InstancedBufferGeometry, MeshStandardNodeMaterial>, chunks: Float32Array, count: number): void {
    const attribute = mesh.geometry.getAttribute(GRASS_CHUNK_ATTRIBUTE) as InstancedBufferAttribute

    mesh.geometry.instanceCount = count
    // Not hidden before the shader has compiled: a draw is what asks for it.
    mesh.visible = count > 0
    if (count === 0 || sameChunks(attribute.array as Float32Array, chunks, count * 3)) return

    ;(attribute.array as Float32Array).set(chunks)
    attribute.needsUpdate = true
  }

  /** Puts the blades' frame at the chunks' origin, at the height the ground map is measured from. @hot */
  protected placeGroup(view: GrassView, camera: PerspectiveCamera, renderer: WebGPURenderer): void {
    const { spacingMeters } = this.settingsValue
    const { originColumn, originRow } = this.chunks
    const ground = this.ground!
    const east = originColumn * spacingMeters
    const north = originRow * spacingMeters

    this.group.matrix.copy(this.plane.frame).multiply(planeToClip.makeTranslation(east, north, ground.baseUp))
    this.group.matrixWorldNeedsUpdate = true
    this.uniforms.origin.value.set(originColumn, originRow)
    this.uniforms.camera.value.set(view.east - east, view.north - north, Math.max(view.heightAboveGround, 0))
    ground.originFromCentre.value.set(east - ground.centre.x, north - ground.centre.y)
    // The canvas's pixels, not the scene pass's: the blades' least width, and so the meadow's look, stays the same at any render scale.
    const height = Math.max(renderer.getDrawingBufferSize(drawingSize).y, 1)

    this.uniforms.pixel.value = 2 / (camera.projectionMatrix.elements[5]! * height)
  }
}

/** @hot */
const sameChunks = (current: Float32Array, next: Float32Array, length: number): boolean => {
  for (let index = 0; index < length; index++) if (current[index] !== next[index]) return false

  return true
}
