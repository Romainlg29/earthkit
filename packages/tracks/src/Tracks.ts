import { GeographicInstances, type CameraTarget, type GeographicInstance, type GroundedTuple } from '@earthkit/globe'
import type { ScreenPosition } from '@earthkit/globe/geodesy'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext, type PluginFrame } from '@earthkit/globe/plugin'
import { VolumeTest, type GeographicVolume } from '@earthkit/globe/query'
import { Box3, Color, Matrix4, Sphere, Vector3, type ColorRepresentation, type Object3D, type PerspectiveCamera } from 'three'

import { Track, type TrackInterpolation, type TrackSample, type TrackState } from './Track.js'
import { TrackClock } from './TrackClock.js'
import { TrackVolumes } from './trackVolumes.js'
import { TrackTrails, type Trail, type TrackTrailOptions } from './trackTrails.js'

/** The settings of a `Tracks` that can change while it runs (`setSettings`). */
export interface TracksSettings {
  /** Objects never look smaller than this, so a ship still shows from space. 0: their true size only. Default: 0. */
  minimumSizePixels?: number
  /** Times the model's size. Default: 1. */
  scale?: number
  /** What heights are above: `'ellipsoid'` (GPS heights, near sea level), or `'ground'`, the terrain below. Default: `'ellipsoid'`. */
  heightReference?: 'ellipsoid' | 'ground'
  /** Whether objects show before their first sample and after their last (past `extrapolateSeconds`). Default: true. */
  showOutsideSamples?: boolean
}

/** The options of a `Tracks`. */
export interface TracksOptions extends TracksSettings {
  /** Names the plugin: give each `Tracks` of an earth its own. Default: `'tracks'`. */
  name?: string
  /**
   * What every object looks like: a mesh or a group of meshes (a loaded glTF scene), with x to the right, y forward and z
   * up, in metres. Use one `Tracks` per kind of object. Its materials stay yours to dispose.
   */
  model: Object3D
  /** The time shown. Share one between several `Tracks`. Default: a clock of its own. */
  clock?: TrackClock
  /** How objects pass from sample to sample. Default: `'smooth'`. */
  interpolation?: TrackInterpolation
  /** How long past its last sample an object keeps going, in seconds. Default: 0. */
  extrapolateSeconds?: number
  /** How long samples are kept, before each object's newest. Set it for live data that never ends. Default: Infinity. */
  historySeconds?: number
  /** The trail behind each object. Null: none. Default: null. */
  trail?: TrackTrailOptions | null
}

/** One object given to `Tracks.add`. */
export interface TrackedObjectOptions {
  samples?: Iterable<TrackSample>
  /** Multiplies the model's own colours, and colours the trail. Default: white. */
  color?: ColorRepresentation
}

/** What the plugin holds per object. */
interface TrackedObject {
  id: string
  /** Its place among the objects, and its instance. */
  index: number
  track: Track
  color: ColorRepresentation
  trail: Trail | null
  state: TrackState
  groundMeters: number
  groundKnown: boolean
  /** The terrain in view (`groundVersion`) and the frame the ground was last read at. */
  groundVersion: number
  groundFrame: number
  /** Whether it has samples to show at the clock's time. */
  shown: boolean
  /** The clock's time it was last placed at, and the size of a pixel there. */
  placedSeconds: number
  metersPerPixel: number
}

/** An object may lie this share of a pixel from where it should: smaller moves wait. */
const UNSEEN_MOVE_PIXELS = 0.2
/** The longest an object that moves too little to see waits before it is placed again (it may be turning), in seconds of the clock. */
const LONGEST_WAIT_SECONDS = 1
/** Below this size of a pixel the ground is read under every moving object each frame; above it, a hill is a pixel or two. */
const NEAR_METERS_PER_PIXEL = 5
/** Frames between two reads of the ground under objects seen from afar. */
const FAR_GROUND_FRAMES = 16

const createState = (): TrackState => ({
  longitudeDegrees: 0,
  latitudeDegrees: 0,
  heightMeters: 0,
  headingDegrees: 0,
  pitchDegrees: 0,
  rollDegrees: 0,
  speedMetersPerSecond: 0,
})
const trailState = createState()
const queryState = createState()
const volumeTest = new VolumeTest()
const instance: GeographicInstance = {
  longitudeDegrees: 0,
  latitudeDegrees: 0,
  heightMeters: 0,
  headingDegrees: 0,
  pitchDegrees: 0,
  rollDegrees: 0,
  scaleX: 1,
  scaleY: 1,
  scaleZ: 1,
}
const cameraPosition = new Vector3()
const scenePoint = new Vector3()
const color = new Color()
const scenePosition: [number, number, number] = [0, 0, 0]

const modelSizeMeters = (model: Object3D): number => 2 * new Box3().setFromObject(model).getBoundingSphere(new Sphere()).radius

/**
 * Moving objects (ships, aircraft, vehicles, players) from the positions the app gives with their times: drawn by the
 * thousand in a few draw calls, smooth between updates, each with a trail if asked, at the time of a `TrackClock`: played
 * back, or live a little behind the real time. A plugin: install it with `earth.addPlugin`.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { TrackClock, Tracks } from '@earthkit/tracks'
 * import { ConeGeometry, Mesh, MeshStandardMaterial } from 'three'
 *
 * declare const earth: Earth
 * declare const socket: WebSocket
 *
 * const ships = new Tracks({
 *   // A cone points along y, as the model must.
 *   model: new Mesh(new ConeGeometry(15, 120), new MeshStandardMaterial()),
 *   clock: new TrackClock({ liveDelaySeconds: 12 }),
 *   minimumSizePixels: 14,
 *   historySeconds: 3600,
 *   trail: { seconds: 900 },
 * })
 *
 * earth.addPlugin(ships)
 * socket.addEventListener('message', ({ data }) => {
 *   const { id, time, longitude, latitude } = JSON.parse(data)
 *   ships.addSample(id, { timeSeconds: time, position: [longitude, latitude] })
 * })
 * ```
 */
export class Tracks implements EarthPlugin {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  readonly clock: TrackClock
  readonly settings: Required<TracksSettings>
  protected readonly instances: GeographicInstances
  protected readonly modelSize: number
  protected readonly trackOptions: { interpolation?: TrackInterpolation; extrapolateSeconds?: number; historySeconds?: number }
  protected trails: TrackTrails | null = null
  protected readonly byId = new Map<string, TrackedObject>()
  /** The objects by their instance: the last takes the place of a removed one. */
  protected readonly objects: TrackedObject[] = []
  protected context: PluginContext | null = null
  protected readonly lastCamera = new Matrix4()
  protected frame = 0
  protected placeAll = true
  /** Counts the changes of the terrain in view, for heights above it; -1 for heights above the ellipsoid. */
  protected groundVersion = -1
  protected lastEdits: unknown = null
  /** Made by the first `queryVolumes`. */
  protected volumes: TrackVolumes | null = null

  constructor(options: TracksOptions) {
    const { name = 'tracks', model, clock = new TrackClock(), interpolation, extrapolateSeconds, historySeconds, trail = null, ...settings } = options

    this.name = name
    this.clock = clock
    this.trackOptions = { interpolation, extrapolateSeconds, historySeconds }
    this.settings = { minimumSizePixels: 0, scale: 1, heightReference: 'ellipsoid', showOutsideSamples: true }
    this.setSettings(settings)
    this.instances = new GeographicInstances({ model, colors: true })
    this.modelSize = modelSizeMeters(model)
    this.setTrail(trail)
  }

  /** Objects held. */
  get size(): number {
    return this.objects.length
  }

  /** The ids of the objects. */
  get ids(): IterableIterator<string> {
    return this.byId.keys()
  }

  install(context: PluginContext): void {
    this.context = context
    this.placeAll = true
    context.addObject(this.instances.object)
    if (this.trails !== null) context.addObject(this.trails.lines.mesh)

    const stopListening = this.clock.subscribe(() => context.earth.requestFrame())

    context.onUpdate(frame => this.update(frame))
    context.onDispose(() => {
      stopListening()
      this.instances.dispose()
      this.trails?.dispose()
      this.context = null
    })
  }

  /** Changes some settings; the others stay. */
  setSettings(settings: TracksSettings): void {
    const defined = Object.entries(settings).filter(([, value]) => value !== undefined)

    Object.assign(this.settings, Object.fromEntries(defined))
    this.changed()
  }

  /** Changes the trails: null takes them away. */
  setTrail(trail: TrackTrailOptions | null): void {
    const trails = trail === null ? null : new TrackTrails(trail)

    this.trails?.dispose()
    this.trails = trails
    for (const object of this.objects) object.trail = trails?.add(object.color) ?? null

    if (trails !== null) this.context?.addObject(trails.lines.mesh)

    this.changed()
  }

  /** Adds an object, or replaces the one with this id. */
  add(id: string, { samples = [], color: objectColor = 'white' }: TrackedObjectOptions = {}): Track {
    this.remove(id)
    const track = new Track(this.trackOptions)

    for (const sample of samples) track.add(sample)

    const object: TrackedObject = {
      id,
      index: this.objects.length,
      track,
      color: objectColor,
      trail: this.trails?.add(objectColor) ?? null,
      state: createState(),
      groundMeters: 0,
      groundKnown: false,
      groundVersion: -1,
      groundFrame: 0,
      shown: false,
      placedSeconds: Number.NaN,
      metersPerPixel: 0,
    }

    this.byId.set(id, object)
    this.objects.push(object)
    this.instances.setColorAt(object.index, color.set(objectColor))
    this.changed()

    return track
  }

  /** Adds a position to an object, making the object when it is new. */
  addSample(id: string, sample: TrackSample): void {
    const object = this.byId.get(id)

    if (object === undefined) {
      this.add(id, { samples: [sample] })

      return
    }

    const { endSeconds, settledSeconds } = object.track
    const { trail } = object

    object.track.add(sample)
    object.placedSeconds = Number.NaN
    // A sample put between others changes the way already gone.
    if (trail !== null) {
      if (sample.timeSeconds <= endSeconds) trail.headSeconds = Number.NaN
      else trail.staleSeconds = Math.min(trail.staleSeconds, settledSeconds)
    }

    this.context?.earth.requestFrame()
  }

  /** Changes an object's colour, and its trail's. False when there is no such object. */
  setColor(id: string, objectColor: ColorRepresentation): boolean {
    const object = this.byId.get(id)

    if (object === undefined) return false

    object.color = objectColor
    this.instances.setColorAt(object.index, color.set(objectColor))
    if (object.trail !== null) this.trails?.setColor(object.trail, objectColor)

    this.context?.earth.requestFrame()

    return true
  }

  /** Removes an object. False when there was none. */
  remove(id: string): boolean {
    const object = this.byId.get(id)

    if (object === undefined) return false

    if (object.trail !== null) this.trails?.remove(object.trail)

    this.byId.delete(id)
    const last = this.objects.pop()!

    if (last !== object) {
      last.index = object.index
      this.objects[last.index] = last
      last.placedSeconds = Number.NaN
      this.instances.setColorAt(last.index, color.set(last.color))
    }

    this.context?.earth.requestFrame()

    return true
  }

  clear(): void {
    this.byId.clear()
    this.objects.length = 0
    this.trails?.lines.clear()
    this.context?.earth.requestFrame()
  }

  /** An object's track: its samples, and where it is at any time (`track.read`). */
  getTrack(id: string): Track | null {
    return this.byId.get(id)?.track ?? null
  }

  /**
   * Where an object is at the clock's time, with its heading and speed; null without one, or before it has a sample. Its
   * height is above the setting's `heightReference`.
   */
  getState(id: string): TrackState | null {
    const state = createState()

    return this.byId.get(id)?.track.read(this.clock.timeSeconds, state) === true ? state : null
  }

  /**
   * An object as a camera target: `earth.camera.follow(tracks.target('F-GKXA'))` keeps it at the centre as it moves. The
   * camera holds while the object is gone.
   */
  target(id: string): CameraTarget {
    const state = createState()
    const position: GroundedTuple = [0, 0, 0]

    return () => {
      const object = this.byId.get(id)

      if (object?.track.read(this.clock.timeSeconds, state) !== true) return null

      position[0] = state.longitudeDegrees
      position[1] = state.latitudeDegrees
      position[2] = state.heightMeters + this.groundOffset(object)

      return position
    }
  }

  /** The object drawn nearest a screen point (CSS pixels from the canvas's corner), within `radiusPixels` of its middle; null for none. */
  pick(screen: ScreenPosition, radiusPixels = 16): string | null {
    const camera = this.context?.earth.camera

    if (camera === undefined) return null

    let nearest: string | null = null
    let nearestPixels = Infinity
    const projected = { xPixels: 0, yPixels: 0, visible: false }

    for (const object of this.objects) {
      if (!object.shown) continue

      this.readScenePosition(object)
      camera.project(scenePosition, projected)
      const distance = Math.hypot(projected.xPixels - screen.xPixels, projected.yPixels - screen.yPixels)
      // A close object is picked on its whole body.
      const reach = Math.max(radiusPixels, (this.modelSize * this.settings.scale) / 2 / Math.max(object.metersPerPixel, 1e-6))

      if (!projected.visible || distance > reach || distance >= nearestPixels) continue

      nearest = object.id
      nearestPixels = distance
    }

    return nearest
  }

  /**
   * The ids of the objects in a volume at the clock's time, written into `target` from its start: a longitude-latitude box
   * between two heights, a polygon between two heights, or a sphere. Heights are above the setting's `heightReference`, as in `getState`. Objects hidden
   * outside their samples (`showOutsideSamples: false`) are left out.
   *
   * @example
   * ```ts
   * import type { Tracks } from '@earthkit/tracks'
   *
   * declare const aircraft: Tracks
   *
   * const overFrance = aircraft.queryVolume({ westDegrees: -5, southDegrees: 42, eastDegrees: 9, northDegrees: 51, minimumHeightMeters: 8000 })
   * const nearParis = aircraft.queryVolume({ center: [2.35, 48.86], radiusMeters: 50_000 })
   * console.log(overFrance.length, nearParis)
   * ```
   */
  queryVolume(volume: GeographicVolume, target: string[] = []): string[] {
    const { timeSeconds } = this.clock
    let found = 0

    volumeTest.set(volume)
    for (const object of this.objects) {
      const { track } = object

      if (!this.isShownAt(track, timeSeconds)) continue

      // Not the state it was placed with: an object that moved too little to see is not placed again.
      track.read(timeSeconds, queryState)
      if (volumeTest.contains(queryState.longitudeDegrees, queryState.latitudeDegrees, queryState.heightMeters)) target[found++] = object.id
    }

    target.length = found

    return target
  }

  /**
   * The ids of the objects in each of many volumes at the clock's time, such as which sector each aircraft is in: one list per
   * volume, written into `target`, its ids in no order. Works out where the objects are once and sorts them into a grid: with
   * thousands of objects, a hundred volumes take little longer than one. Otherwise as `queryVolume`. When a volume is wrong it
   * throws, with the lists of those before it written.
   *
   * @example
   * ```ts
   * import type { GeographicVolume } from '@earthkit/globe/query'
   * import type { Tracks } from '@earthkit/tracks'
   *
   * declare const aircraft: Tracks
   * declare const sectors: Map<string, GeographicVolume>
   *
   * const found = aircraft.queryVolumes([...sectors.values()])
   *
   * for (const [index, name] of [...sectors.keys()].entries()) console.log(name, found[index])
   * ```
   */
  queryVolumes(volumes: readonly GeographicVolume[], target: string[][] = []): string[][] {
    const { timeSeconds } = this.clock
    const placed = (this.volumes ??= new TrackVolumes())

    placed.begin(this.objects.length)
    for (const { id, track } of this.objects) {
      if (!this.isShownAt(track, timeSeconds)) continue

      track.read(timeSeconds, queryState)
      placed.add(id, queryState)
    }

    return placed.query(volumes, target)
  }

  protected changed(): void {
    this.placeAll = true
    this.context?.earth.requestFrame()
  }

  /** @hot */
  protected update(frame: PluginFrame): boolean {
    const { earth, camera } = frame
    const running = this.clock.tick(performance.now())
    const nowSeconds = this.clock.timeSeconds
    const cameraMoved = !this.lastCamera.equals(camera.matrixWorld)
    const placeAll = this.instances.begin(camera, earth.view) || this.placeAll

    const terrain = this.watchTerrain(earth)

    this.trails?.begin(nowSeconds, terrain)
    this.placeAll = false
    this.frame++
    this.lastCamera.copy(camera.matrixWorld)
    cameraPosition.setFromMatrixPosition(camera.matrixWorld)
    const pixelAngle = this.pixelAngle(frame)
    // The size on screen, and how exactly it must be placed, depend on the distance.
    const placeMoved = placeAll || cameraMoved
    let waitsForGround = false

    for (let index = 0; index < this.objects.length; index++) {
      const object = this.objects[index]!

      if (placeMoved || this.isPlaceDue(object, nowSeconds)) this.place(frame, index, pixelAngle)

      if (object.shown && this.isGroundStale(object)) waitsForGround = true

      this.extendTrail(object, nowSeconds)
    }

    this.instances.commit(this.objects.length)
    this.trails?.update(frame)

    return waitsForGround || (running && this.objects.length > 0)
  }

  /** The terrain the heights are above, or null for the ellipsoid; the trails are laid again once it is reshaped. @hot */
  protected watchTerrain({ terrain }: PluginFrame['earth']): PluginFrame['earth']['terrain'] {
    const followed = this.settings.heightReference === 'ground' ? terrain : null

    this.groundVersion = followed?.visibleTilesVersion ?? -1
    if (followed === null || followed.terrainEdits === this.lastEdits) return followed

    this.lastEdits = followed.terrainEdits
    for (const { trail } of this.objects) if (trail !== null) trail.headSeconds = Number.NaN

    return followed
  }

  /** @hot */
  protected extendTrail(object: TrackedObject, nowSeconds: number): void {
    const { trail, track } = object

    if (trail === null || this.trails === null || track.sampleCount === 0) return

    trail.heightMeters = this.groundOffset(object)
    this.trails.extend(trail, track, trailState, nowSeconds)
  }

  /** What a pixel covers a metre away, in metres. @hot */
  protected pixelAngle({ camera, earth }: PluginFrame): number {
    // Times the projection's vertical scale, a perspective camera's field of view.
    const verticalScale = (camera as PerspectiveCamera).projectionMatrix.elements[5]!

    return 2 / (verticalScale * Math.max(earth.camera.viewportHeightPixels, 1))
  }

  /** @hot */
  protected isPlaceDue(object: TrackedObject, nowSeconds: number): boolean {
    return this.hasMoved(object, nowSeconds) || this.isGroundDue(object)
  }

  /** Whether an object went far enough since it was placed for it to show. @hot */
  protected hasMoved(object: TrackedObject, nowSeconds: number): boolean {
    const elapsed = Math.abs(nowSeconds - object.placedSeconds)

    if (elapsed === 0) return false

    // From nearby a climb, a turn on the spot or a start show at once.
    if (object.metersPerPixel < NEAR_METERS_PER_PIXEL) return true

    return !(elapsed < LONGEST_WAIT_SECONDS && elapsed * object.state.speedMetersPerSecond < UNSEEN_MOVE_PIXELS * object.metersPerPixel)
  }

  /** @hot */
  protected place(frame: PluginFrame, index: number, pixelAngle: number): void {
    const object = this.objects[index]!
    const { state, track } = object
    const { settings, clock } = this
    const { timeSeconds } = clock

    track.read(timeSeconds, state)
    object.shown = this.isShownAt(track, timeSeconds)
    object.placedSeconds = timeSeconds
    if (object.shown && settings.heightReference === 'ground') this.readGround(frame, object)

    this.readScenePosition(object)
    frame.earth.camera.toScenePosition(scenePosition, scenePoint)
    object.metersPerPixel = scenePoint.distanceTo(cameraPosition) * pixelAngle
    const smallest = this.modelSize > 0 ? (settings.minimumSizePixels * object.metersPerPixel) / this.modelSize : 0
    const scale = object.shown ? Math.max(settings.scale, smallest) : 0

    instance.longitudeDegrees = scenePosition[0]
    instance.latitudeDegrees = scenePosition[1]
    instance.heightMeters = scenePosition[2]
    instance.headingDegrees = state.headingDegrees
    instance.pitchDegrees = state.pitchDegrees
    instance.rollDegrees = state.rollDegrees
    instance.scaleX = scale
    instance.scaleY = scale
    instance.scaleZ = scale
    this.instances.setAt(index, instance)
  }

  /** Whether a track has a place to show at a time. @hot */
  protected isShownAt(track: Track, timeSeconds: number): boolean {
    if (track.sampleCount === 0) return false

    return this.settings.showOutsideSamples || (timeSeconds >= track.startSeconds && timeSeconds <= track.endSeconds + track.extrapolateSeconds)
  }

  /** Where an object was last placed, into `scenePosition`. @hot */
  protected readScenePosition(object: TrackedObject): void {
    scenePosition[0] = object.state.longitudeDegrees
    scenePosition[1] = object.state.latitudeDegrees
    scenePosition[2] = object.state.heightMeters + this.groundOffset(object)
  }

  /** @hot */
  protected groundOffset(object: TrackedObject): number {
    return this.settings.heightReference === 'ground' ? object.groundMeters : 0
  }

  /** Whether the ground may be read again: far objects take turns, each some frames after its last time. @hot */
  protected mayReadGround(object: TrackedObject): boolean {
    return !object.groundKnown || object.metersPerPixel < NEAR_METERS_PER_PIXEL || this.frame - object.groundFrame >= FAR_GROUND_FRAMES
  }

  /** Whether the terrain changed since an object, standing or not, was put on it. @hot */
  protected isGroundStale(object: TrackedObject): boolean {
    return this.settings.heightReference === 'ground' && object.groundVersion !== this.groundVersion
  }

  /** @hot */
  protected isGroundDue(object: TrackedObject): boolean {
    return object.shown && this.isGroundStale(object) && this.mayReadGround(object)
  }

  /** The terrain under an object; the last known where none is loaded. @hot */
  protected readGround({ earth }: PluginFrame, object: TrackedObject): void {
    if (!this.mayReadGround(object)) return

    const { longitudeDegrees, latitudeDegrees } = object.state
    const degrees = Math.PI / 180

    const groundMeters = earth.terrain?.sampleElevation(longitudeDegrees * degrees, latitudeDegrees * degrees) ?? null

    object.groundVersion = this.groundVersion
    object.groundFrame = this.frame
    if (groundMeters === null) return

    object.groundMeters = groundMeters
    object.groundKnown = true
  }
}
